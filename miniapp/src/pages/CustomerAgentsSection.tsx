import { FormEvent } from 'react';
import {
  CustomerAgent,
  CustomerAgentInput,
  CustomerAgentVersion,
  CustomerAgentTemplatePreview,
  CustomerTemplateVariableInput,
} from '@/services/customerAccounts/customerApi';

type CustomerAgentsSectionProps = {
  agents: CustomerAgent[];
  role: string | null;
  stagingTestCallsAvailable: boolean;
  error: string;
  versionError: string;
  testCallError: string;
  fields: CustomerAgentInput;
  editingAgentId: string | null;
  submitting: boolean;
  publishingAgentId: string | null;
  previewingAgentId: string | null;
  loadingVersionsAgentId: string | null;
  expandedVersionAgentId: string | null;
  rollingBackAgentId: string | null;
  testingAgentId: string | null;
  testDestinations: Record<string, string>;
  pendingTestCall: { agentId: string } | null;
  testVariableValues: Record<string, Record<string, string | boolean>>;
  agentVersions: Record<string, CustomerAgentVersion[]>;
  agentPreviews: Record<string, CustomerAgentTemplatePreview>;
  onFieldChange: (field: keyof CustomerAgentInput, value: string) => void;
  onTemplateVariablesChange: (variables: CustomerTemplateVariableInput[]) => void;
  onDestinationChange: (agentId: string, value: string) => void;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
  onCancelEdit: () => void;
  onPublish: (agent: CustomerAgent) => void;
  onPreview: (agent: CustomerAgent) => void;
  onClone: (agent: CustomerAgent) => void;
  onEdit: (agent: CustomerAgent) => void;
  onArchive: (agent: CustomerAgent) => void;
  onToggleVersions: (agentId: string) => void;
  onRollback: (agent: CustomerAgent, version: CustomerAgentVersion) => void;
  onTestCall: (agent: CustomerAgent) => void;
  onTestVariableChange: (agentId: string, variableName: string, value: string | boolean) => void;
};

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

export function CustomerAgentsSection({
  agents, role, stagingTestCallsAvailable, error, versionError, testCallError, fields,
  editingAgentId, submitting, publishingAgentId, previewingAgentId, loadingVersionsAgentId,
  expandedVersionAgentId, rollingBackAgentId, testingAgentId, testDestinations,
  pendingTestCall, testVariableValues, agentVersions, agentPreviews, onFieldChange, onTemplateVariablesChange, onDestinationChange, onSave,
  onCancelEdit, onPublish, onPreview, onClone, onEdit, onArchive, onToggleVersions, onRollback, onTestCall, onTestVariableChange,
}: CustomerAgentsSectionProps) {
  return (
    <section className="customer-panel" aria-labelledby="customer-agent-heading">
      <div className="customer-panel-heading">
        <div><div className="customer-eyebrow">Agent configuration</div><h2 id="customer-agent-heading">Your agents</h2></div>
        <span className="customer-count">{agents.length}</span>
      </div>
      {error ? <div className="customer-alert customer-alert--error" role="alert">{error}</div> : null}
      <form className="customer-form customer-form--compact" onSubmit={onSave}>
        <label>
          Agent name
          <input value={fields.name} onChange={(event) => onFieldChange('name', event.target.value)} minLength={2} maxLength={80} required />
          <span className="customer-field-hint">2–80 characters</span>
        </label>
        <label>
          Description <span className="customer-field-optional">(optional)</span>
          <textarea value={fields.description || ''} onChange={(event) => onFieldChange('description', event.target.value)} maxLength={500} rows={2} />
        </label>
        <label>
          Instructions
          <textarea value={fields.system_prompt} onChange={(event) => onFieldChange('system_prompt', event.target.value)} maxLength={12000} rows={4} required />
          <span className="customer-field-hint">Up to 12,000 characters. Tool execution and provider settings are not available.</span>
        </label>
        <label>
          First spoken message
          <textarea value={fields.first_message} onChange={(event) => onFieldChange('first_message', event.target.value)} maxLength={1000} rows={2} required />
          <span className="customer-field-hint">Up to 1,000 characters</span>
        </label>
        <fieldset className="customer-form__group">
          <legend>Typed template variables <span className="customer-field-optional">(optional)</span></legend>
          <p className="customer-field-hint">Declare values referenced as {'{{variable_name}}'} in instructions or the first message. Declarations are saved with this revision; they do not run tools or configure a provider.</p>
          {(fields.template_variables || []).map((variable, index) => (
            <div className="customer-agent-variable" key={`${index}-${variable.name}`}>
              <label>
                Variable name
                <input value={variable.name} onChange={(event) => {
                  const next = [...(fields.template_variables || [])];
                  next[index] = { ...variable, name: event.target.value };
                  onTemplateVariablesChange(next);
                }} maxLength={64} pattern="[a-z][a-z0-9_]*" placeholder="customer_name" required />
              </label>
              <label>
                Type
                <select value={variable.type} onChange={(event) => {
                  const type = event.target.value as CustomerTemplateVariableInput['type'];
                  const next = [...(fields.template_variables || [])];
                  const updated = { ...variable, type, ...(type === 'enum' ? { options: variable.options || [] } : { options: undefined }) };
                  if (type !== variable.type) {
                    delete updated.default_value;
                    delete updated.example_value;
                    delete updated.validation;
                  }
                  next[index] = updated;
                  onTemplateVariablesChange(next);
                }}>
                  <option value="string">Text</option>
                  <option value="number">Number</option>
                  <option value="boolean">Yes or no</option>
                  <option value="date">Date</option>
                  <option value="enum" disabled={variable.source === 'secret_reference'}>Choice list</option>
                </select>
              </label>
              <label>
                Description <span className="customer-field-optional">(optional)</span>
                <input value={variable.description || ''} onChange={(event) => {
                  const next = [...(fields.template_variables || [])];
                  next[index] = { ...variable, description: event.target.value };
                  onTemplateVariablesChange(next);
                }} maxLength={500} />
              </label>
              {variable.type === 'enum' ? (
                <label>
                  Choices, one per line
                  <textarea value={(variable.options || []).join('\n')} onChange={(event) => {
                    const options = event.target.value.split('\n').map((option) => option.trim()).filter(Boolean);
                    const next = [...(fields.template_variables || [])];
                    next[index] = { ...variable, options };
                    onTemplateVariablesChange(next);
                  }} rows={3} maxLength={12099} required />
                </label>
              ) : null}
              <label className="customer-agent-variable__required">
                <input type="checkbox" checked={variable.required} onChange={(event) => {
                  const next = [...(fields.template_variables || [])];
                  next[index] = { ...variable, required: event.target.checked };
                  onTemplateVariablesChange(next);
                }} />
                Required when previewing or starting an approved staging test call
              </label>
              <button type="button" className="customer-button" onClick={() => onTemplateVariablesChange((fields.template_variables || []).filter((_, entryIndex) => entryIndex !== index))}>
                Remove variable
              </button>
            </div>
          ))}
          <button type="button" className="customer-button" disabled={(fields.template_variables || []).length >= 50} onClick={() => {
            const variables = fields.template_variables || [];
            let suffix = variables.length + 1;
            while (variables.some((variable) => variable.name === `variable_${suffix}`)) suffix += 1;
            onTemplateVariablesChange([...variables, { name: `variable_${suffix}`, type: 'string', required: false }]);
          }}>Add variable</button>
        </fieldset>
        <div className="customer-agent-form-actions">
          <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
            {submitting ? 'Saving…' : editingAgentId ? 'Update agent' : 'Save agent'}
          </button>
          {editingAgentId ? <button className="customer-button" type="button" onClick={onCancelEdit} disabled={submitting}>Cancel edit</button> : null}
        </div>
      </form>
      <div className="customer-agent-list">
        {agents.length ? agents.map((agent) => (
          <article className="customer-agent-card" key={agent.id}>
            <div className="customer-agent-card__heading"><h3>{agent.name}</h3><span>{agent.status}</span></div>
            {agent.description ? <p>{agent.description}</p> : null}
            <p className="customer-muted">First message: “{agent.first_message}”</p>
            {Number.isSafeInteger(agent.version_number) ? <small>Latest saved revision {agent.version_number}</small> : null}
            <small>{Number.isSafeInteger(agent.published_version_number) ? `Workspace-published revision ${agent.published_version_number}` : 'No revision published'}</small>
            {role === 'owner' && agent.has_unpublished_changes ? (
              <button type="button" className="customer-button customer-button--primary" onClick={() => onPublish(agent)} disabled={publishingAgentId === agent.id}>
                {publishingAgentId === agent.id ? 'Publishing…' : `Publish revision ${agent.version_number}`}
              </button>
            ) : null}
            <small className="customer-muted">Publishing records a workspace version only; live deployment and customer calls are not available.</small>
            <small>Updated {formatDate(agent.updated_at)}</small>
            <div className="customer-agent-card__actions">
              <button type="button" className="customer-button" onClick={() => onClone(agent)} disabled={submitting} aria-label={`Create a draft copy of ${agent.name}`}>Duplicate as draft</button>
              <button type="button" className="customer-button" onClick={() => onPreview(agent)} disabled={previewingAgentId === agent.id}>
                {previewingAgentId === agent.id ? 'Preparing preview…' : 'Preview saved revision'}
              </button>
              <button type="button" className="customer-button" onClick={() => onEdit(agent)} disabled={submitting}>Edit</button>
              <button type="button" className="customer-button" onClick={() => onArchive(agent)} disabled={submitting}>Archive</button>
              <button type="button" className="customer-button" onClick={() => onToggleVersions(agent.id)} disabled={loadingVersionsAgentId === agent.id} aria-expanded={expandedVersionAgentId === agent.id}>
                {loadingVersionsAgentId === agent.id ? 'Loading history…' : expandedVersionAgentId === agent.id ? 'Hide history' : 'Version history'}
              </button>
            </div>
            {agentPreviews[agent.id] ? (
              <div className="customer-agent-preview" aria-label={`Preview for revision ${agentPreviews[agent.id].version_number}`}>
                <h4>Saved revision {agentPreviews[agent.id].version_number} preview</h4>
                {agentPreviews[agent.id].valid ? (
                  <>
                    <p><strong>Instructions</strong></p>
                    <p className="customer-agent-version__text">{agentPreviews[agent.id].system_prompt}</p>
                    <p><strong>First message</strong></p>
                    <p className="customer-agent-version__text">{agentPreviews[agent.id].first_message}</p>
                    {agentPreviews[agent.id].unresolved_secret_references.length ? (
                      <p className="customer-muted">Secret references stay unresolved in this preview.</p>
                    ) : null}
                  </>
                ) : (
                  <div className="customer-alert customer-alert--error" role="status">
                    This revision could not be previewed. {agentPreviews[agent.id].issues.map((issue) => `${issue.path ? `${issue.path}: ` : ''}${issue.code}${issue.name ? ` (${issue.name})` : issue.reference ? ` (${issue.reference})` : ''}`).join('; ')}
                  </div>
                )}
              </div>
            ) : null}
            {expandedVersionAgentId === agent.id ? (
              <div className="customer-agent-versions" aria-label={`Version history for ${agent.name}`}>
                <h4>Saved configuration revisions</h4>
                {versionError ? <div className="customer-alert customer-alert--error" role="alert">{versionError}</div> : null}
                {loadingVersionsAgentId === agent.id ? <p className="customer-muted">Loading saved revisions…</p> : null}
                {!loadingVersionsAgentId && !versionError && !(agentVersions[agent.id] || []).length ? <p className="customer-muted">No saved revisions are available.</p> : null}
                {(agentVersions[agent.id] || []).map((version) => (
                  <article className="customer-agent-version" key={version.id}>
                    <div className="customer-agent-card__heading"><strong>Revision {version.version_number}</strong><small>{formatDate(version.created_at)}</small></div>
                    {version.published_at ? <small>{version.is_published ? 'Current published version' : 'Previously published'} · {formatDate(version.published_at)}</small> : null}
                    <p>{version.name}{version.rollback_of_version ? ` · restored from revision ${version.rollback_of_version}` : ''}</p>
                    <details>
                      <summary>View saved text</summary>
                      <p><strong>Instructions</strong></p><p className="customer-agent-version__text">{version.system_prompt}</p>
                      <p><strong>First message</strong></p><p className="customer-agent-version__text">{version.first_message}</p>
                    </details>
                    {role === 'owner' && version.version_number !== agent.version_number ? (
                      <button type="button" className="customer-button" onClick={() => onRollback(agent, version)} disabled={rollingBackAgentId === agent.id}>
                        {rollingBackAgentId === agent.id ? 'Restoring…' : `Restore revision ${version.version_number}`}
                      </button>
                    ) : null}
                  </article>
                ))}
              </div>
            ) : null}
            {stagingTestCallsAvailable && role === 'owner' ? (
              <form className="customer-test-call-form" onSubmit={(event) => { event.preventDefault(); onTestCall(agent); }}>
                {(agent.template_variables || []).filter((variable) => variable.source !== 'secret_reference').map((variable) => {
                  const currentValues = testVariableValues[agent.id] || {};
                  const current = currentValues[variable.name];
                  const defaultValue = variable.default_value;
                  const value = current ?? (typeof defaultValue === 'boolean' ? '' : defaultValue === undefined ? '' : String(defaultValue));
                  const disabled = Boolean(pendingTestCall) || testingAgentId === agent.id;
                  return (
                    <label key={variable.name}>
                      {variable.description || variable.name}{variable.required ? ' *' : ' (optional)'}
                      {variable.type === 'boolean' ? (
                        <span className="customer-test-call-form__checkbox">
                          <input type="checkbox" checked={typeof current === 'boolean' ? current : defaultValue === true}
                            onChange={(event) => onTestVariableChange(agent.id, variable.name, event.target.checked)} disabled={disabled} />
                          Yes
                        </span>
                      ) : variable.type === 'enum' ? (
                        <select value={typeof value === 'string' ? value : ''} onChange={(event) => onTestVariableChange(agent.id, variable.name, event.target.value)} disabled={disabled} required={variable.required}>
                          <option value="">Choose an option</option>
                          {(variable.options || []).map((option) => <option key={option} value={option}>{option}</option>)}
                        </select>
                      ) : (
                        <input type={variable.type === 'number' ? 'number' : variable.type === 'date' ? 'date' : 'text'}
                          inputMode={variable.type === 'number' ? 'decimal' : undefined}
                          value={typeof value === 'string' ? value : ''}
                          onChange={(event) => onTestVariableChange(agent.id, variable.name, event.target.value)}
                          min={variable.type === 'number' ? variable.validation?.min : undefined}
                          max={variable.type === 'number' ? variable.validation?.max : undefined}
                          minLength={variable.type === 'string' ? variable.validation?.min_length : undefined}
                          maxLength={variable.type === 'string' ? variable.validation?.max_length : undefined}
                          disabled={disabled} required={variable.required && defaultValue === undefined} />
                      )}
                    </label>
                  );
                })}
                {(agent.template_variables || []).filter((variable) => variable.source === 'secret_reference').map((variable) => (
                  <p key={variable.name} className="customer-field-hint">{variable.required ? 'Required ' : 'Optional '}secret reference “{variable.name}” is not resolved by customer staging calls.</p>
                ))}
                {pendingTestCall?.agentId === agent.id ? <p className="customer-field-hint">Retry uses the original variable values saved for this unresolved request.</p> : null}
                {!pendingTestCall && (agent.template_variables || []).some((variable) => variable.source !== 'secret_reference') ? (
                  <p className="customer-field-hint">If the outcome is uncertain, entered values stay in this tab’s session storage until the same request is resolved.</p>
                ) : null}
                <label>
                  Approved staging destination
                  <input type="tel" inputMode="tel" autoComplete="tel" placeholder="+15551234567" value={testDestinations[agent.id] || ''}
                    onChange={(event) => onDestinationChange(agent.id, event.target.value)} maxLength={16} pattern="\+[1-9][0-9]{1,14}" required disabled={Boolean(pendingTestCall && pendingTestCall.agentId !== agent.id)} />
                </label>
                <button className="customer-button customer-button--primary" type="submit" disabled={testingAgentId === agent.id || Boolean(pendingTestCall && pendingTestCall.agentId !== agent.id)}>
                  {testingAgentId === agent.id ? 'Submitting…' : pendingTestCall?.agentId === agent.id ? 'Retry same call' : 'Start staging test call'}
                </button>
              </form>
            ) : null}
          </article>
        )) : <p className="customer-empty">No agents yet. Save an agent configuration above to begin building your workspace.</p>}
      </div>
      {testCallError ? <div className="customer-alert customer-alert--error" role="alert">{testCallError}</div> : null}
      <p className="customer-small customer-muted">Agents use the server-configured provider only. Provider selection, language and voice choices, integrations, and tools are not customer-configurable. Staging test calls appear only when enabled by the operator and use an exact server-side destination allowlist.</p>
    </section>
  );
}
