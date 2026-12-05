// 配置持久化：校验输入、检查修改冲突，完整写入后再原子替换旧文件。
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { extname, isAbsolute, join } from 'node:path';
import { defaultSettings, PLATFORMS, settingsSchema, type Platform, type SettingsResult } from '@shared/contracts/settings';
import { app } from 'electron';
import { defaultTerrainDataDir, resolveTerrainDataDir, validateTerrainDataDir } from '@main/terrain/root';
import { createCredentials } from './credentials';

// 文件内容摘要作为修订标识，用于发现读取之后、保存之前已发生的外部修改。
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

export function createSettingsStore(directory: string) {
  const path = join(directory, 'settings.json');
  const credentials = createCredentials(directory);
  let saving = false;
  // 只有文件不存在时返回默认值；损坏或未知版本必须报错，不能自动覆盖。
  async function load(): Promise<SettingsResult> {
    try {
      const text = await readFile(path, 'utf8');
      const parsed = settingsSchema.safeParse(JSON.parse(text));
      if (!parsed.success) throw parsed.error;
      if (!parsed.data.engineeringTabIntroduced) {
        if (!parsed.data.visibleTabs.includes('engineering')) parsed.data.visibleTabs.push('engineering');
        parsed.data.engineeringTabIntroduced = true;
      }
      return { ok: true, settings: parsed.data, revision: digest(text) };
    } catch (error) {
      if (missing(error)) return { ok: true, settings: defaultSettings(), revision: null };
      console.error('Settings load failed', error);
      return { ok: false, message: `无法读取设置：${error instanceof Error ? error.message : String(error)}` };
    }
  }
  
  async function save(input: unknown, revision: unknown, keyChange?: unknown, subtitleKeyChange?: unknown,
    materialConsentVersion?: 2 | 3, openaiKeyChange?: unknown, consentProvider: 'deepseek' | 'openai' = 'deepseek'): Promise<SettingsResult> {
    // IPC 参数在运行时并不可信，不能只依靠 TypeScript 类型声明。
    if (saving) return { ok: false, message: '正在保存设置，请稍后重试。' };
    const parsed = settingsSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: parsed.error.message };
    if (!(revision === null || typeof revision === 'string'))
      return { ok: false, message: '设置修订标识必须是字符串或 null。' };
    if (keyChange !== undefined && keyChange !== null &&
      (typeof keyChange !== 'string' || !/^[\x21-\x7e]+$/.test(keyChange)))
      return { ok: false, message: 'API Key 格式不正确，请检查是否包含空格或换行。' };
    if (subtitleKeyChange !== undefined && subtitleKeyChange !== null &&
      (typeof subtitleKeyChange !== 'string' || !/^[\x21-\x7e]+$/.test(subtitleKeyChange)))
      return { ok: false, message: 'Transcript Guru Key 格式不正确，请检查是否包含空格或换行。' };
    if (openaiKeyChange !== undefined && openaiKeyChange !== null &&
      (typeof openaiKeyChange !== 'string' || !/^[\x21-\x7e]+$/.test(openaiKeyChange)))
      return { ok: false, message: 'OpenAI API Key 格式不正确。' };
    saving = true;
    let createdOpenAIKey: string | undefined;
    let createdKey: string | undefined;
    let createdSubtitleKey: string | undefined;
    let committed = false;
    const temporary = join(directory, `.settings-${randomUUID()}.tmp`);
    try {
      try { await validateTerrainDataDir(resolveTerrainDataDir(parsed.data.terrain.dataDir, defaultTerrainDataDir(app.getAppPath(), app.isPackaged, app.getPath('userData'), __dirname))); }
      catch (error) { return { ok: false, message: error instanceof Error ? error.message : '地形数据目录无效。' }; }
      const fields: Partial<Record<Platform, string>> = {};
      for (const platform of PLATFORMS) {
        const source = parsed.data.sources[platform];
        if (!source.path && !source.enabled) continue;
        if (!isAbsolute(source.path) || source.path.includes('\0') || !['.md', '.markdown'].includes(extname(source.path).toLowerCase())) {
          fields[platform] = '请选择 Markdown 文件的绝对路径。';
          continue;
        }
        // 停用来源可保留暂时离线的路径，启用时才要求文件当前存在且可读。
        if (!source.enabled) continue;
        try {
          if (!(await stat(source.path)).isFile()) throw new Error('请选择普通 Markdown 文件。');
          await access(source.path, constants.R_OK);
        } catch (error) { fields[platform] = error instanceof Error ? error.message : String(error); }
      }
      if (Object.keys(fields).length) return { ok: false, message: '请修正标出的来源后再保存。', fields };
      if (parsed.data.notesPath) {
        try {
          if (!isAbsolute(parsed.data.notesPath) || !(await stat(parsed.data.notesPath)).isDirectory()) throw new Error('笔记库必须是本机目录的绝对路径。');
          await access(parsed.data.notesPath, constants.R_OK | constants.W_OK);
        } catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) }; }
      }
      if (parsed.data.studio.dataDir && (!isAbsolute(parsed.data.studio.dataDir) || parsed.data.studio.dataDir.includes('\0')))
        return { ok: false, message: '模型目录必须是有效的绝对路径。' };
      const current = await load();
      // 这是乐观冲突检查，不是对任意外部编辑器加文件锁。
      if (!current.ok) return current;
      if (current.revision !== revision) return { ok: false, message: '设置文件已被其他操作修改。请取消当前编辑并重新打开设置，避免覆盖新配置。' };
      await mkdir(directory, { recursive: true, mode: 0o700 });
      // 凭据先写新文件，再原子切换引用；UI 不能指定其他密钥或伪造授权记录。
      if (typeof openaiKeyChange === 'string') createdOpenAIKey = await credentials.write(openaiKeyChange);
      parsed.data.openai = { credentialId: openaiKeyChange === null ? null : createdOpenAIKey ?? current.settings.openai.credentialId,
        consentVersion: Math.max(current.settings.openai.consentVersion, consentProvider === 'openai' ? materialConsentVersion ?? 0 : 0) };
      if (typeof keyChange === 'string') createdKey = await credentials.write(keyChange);
      if (typeof subtitleKeyChange === 'string') createdSubtitleKey = await credentials.write(subtitleKeyChange);
      parsed.data.ai = { credentialId: keyChange === null ? null : createdKey ?? current.settings.ai.credentialId,
        consentVersion: Math.max(current.settings.ai.consentVersion, consentProvider === 'deepseek' ? materialConsentVersion ?? 0 : 0) };
      parsed.data.subtitles = { credentialId: subtitleKeyChange === null ? null : createdSubtitleKey ?? current.settings.subtitles.credentialId,
        consentVersion: subtitleKeyChange === null ? 0 : createdSubtitleKey ? 1 : current.settings.subtitles.consentVersion };
      const text = JSON.stringify(parsed.data, null, 2) + '\n';
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(text, 'utf8'); await file.sync(); }
      finally { await file.close(); }
      // 临时文件完全写入并 sync 后才替换正式文件，写入失败不会发布半份配置。
      await rename(temporary, path);
      committed = true;
      const oldOpenAIKey = current.settings.openai.credentialId;
      if (oldOpenAIKey && oldOpenAIKey !== parsed.data.openai.credentialId) await credentials.remove(oldOpenAIKey);
      const oldKey = current.settings.ai.credentialId;
      if (oldKey && oldKey !== parsed.data.ai.credentialId) await credentials.remove(oldKey);
      const oldSubtitleKey = current.settings.subtitles.credentialId;
      if (oldSubtitleKey && oldSubtitleKey !== parsed.data.subtitles.credentialId) await credentials.remove(oldSubtitleKey);
      return { ok: true, settings: parsed.data, revision: digest(text) };
    } catch (error) {
      console.error('Settings save failed', error);
      return { ok: false, message: `保存失败：${error instanceof Error ? error.message : String(error)}` };
    } finally {
      await unlink(temporary).catch(() => undefined);
      if (createdOpenAIKey && !committed) await credentials.remove(createdOpenAIKey);
      if (createdKey && !committed) await credentials.remove(createdKey);
      if (createdSubtitleKey && !committed) await credentials.remove(createdSubtitleKey);
      saving = false;
    }
  }
  return { load, save,
    async getKey(credentialId?: string, provider: 'deepseek' | 'openai' = 'deepseek') {
      const result = await load();
      if (!result.ok) throw new Error(result.message);
      const config = provider === 'openai' ? result.settings.openai : result.settings.ai;
      if (credentialId !== undefined && config.credentialId !== credentialId) throw new Error('AI 凭据已变更。');
      return credentials.read(config.credentialId);
    },
    async getSubtitleKey(credentialId: string) {
      const result = await load();
      if (!result.ok) throw new Error(result.message);
      if (result.settings.subtitles.credentialId !== credentialId) throw new Error('字幕凭据已变更。');
      return credentials.read(credentialId);
    },
    async allowMaterials(requiredVersion: 2 | 3, provider: 'deepseek' | 'openai' = 'deepseek') {
      const result = await load();
      if (!result.ok) throw new Error(result.message);
      const saved = await save(result.settings, result.revision, undefined, undefined, requiredVersion, undefined, provider);
      if (!saved.ok) throw new Error(saved.message);
    }
  };
}
