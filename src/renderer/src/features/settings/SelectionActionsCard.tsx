import {
  SELECTION_ACTION_META,
  SELECTION_MODULES,
  SELECTION_MODULE_DESCRIPTORS,
  type SelectionActionKind,
  type SelectionActionsSettings,
  type SelectionModuleId
} from '@shared/contracts/selection-actions';
import { Checkbox } from '@renderer/components/Checkbox';

function isEnabled(settings: SelectionActionsSettings, moduleId: SelectionModuleId, action: SelectionActionKind): boolean {
  if (moduleId === 'translation') return action === 'translate' ? settings.translation.translate : false;
  return settings[moduleId][action];
}

function toggleAction(
  settings: SelectionActionsSettings,
  moduleId: SelectionModuleId,
  action: SelectionActionKind,
  checked: boolean
): SelectionActionsSettings {
  if (moduleId === 'translation') {
    if (action !== 'translate') return settings;
    return { ...settings, translation: { translate: checked } };
  }
  return {
    ...settings,
    [moduleId]: { ...settings[moduleId], [action]: checked }
  };
}

export function SelectionActionsCard({ value, onChange }: {
  value: SelectionActionsSettings;
  onChange(next: SelectionActionsSettings): void;
}) {
  return <>
    {SELECTION_MODULES.map(moduleId => {
      const descriptor = SELECTION_MODULE_DESCRIPTORS[moduleId];
      const enabledCount = descriptor.capabilities.filter(action => isEnabled(value, moduleId, action)).length;
      const statusText = enabledCount === 0
        ? '已关闭'
        : descriptor.capabilities.length === 1
          ? '已开启'
          : `已开启 ${enabledCount}/${descriptor.capabilities.length}`;
      return (
        <section key={moduleId} className="source-card selection-config-card">
          <div className="source-heading">
            <div>
              <h4>{descriptor.label}</h4>
              <p className="settings-note selection-config-desc">{descriptor.description}</p>
            </div>
            <span className={`selection-config-badge${enabledCount > 0 ? ' is-active' : ''}`}>{statusText}</span>
          </div>
          <div className="selection-config-options">
            {descriptor.capabilities.map(action => {
              const meta = SELECTION_ACTION_META[action];
              const checked = isEnabled(value, moduleId, action);
              return (
                <div key={action} className="selection-config-row">
                  <Checkbox
                    className="source-toggle selection-config-checkbox"
                    label={meta.label}
                    checked={checked}
                    onChange={event => onChange(toggleAction(value, moduleId, action, event.target.checked))}
                  />
                  <span className="settings-note">{meta.description}</span>
                </div>
              );
            })}
          </div>
          {descriptor.note ? <p className="settings-note selection-config-note">{descriptor.note}</p> : null}
        </section>
      );
    })}
  </>;
}
