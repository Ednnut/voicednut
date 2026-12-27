import {
  HOME_ACCESS_COPY,
  LAUNCHER_ACCESS_COPY,
  ROLE_SUPPORT_COPY,
  SUPPORT_LINKS_BY_ROLE,
  describeSessionIdentityLabel,
  describeSessionRole,
  describeSessionSource,
  normalizeSessionRoleKey,
  resolveCommandAccessSummary,
  resolveLauncherCommandInventory,
} from '../src/contracts/miniappAccessExperience.js';
import {
  getCommandPageCatalog as getCatalogEntries,
  hasCommandPageAccess,
  resolveAccessLevelFromRole,
  resolveCommandPageTitle,
} from '../src/contracts/commandPageCatalog.js';
import {
  MINIAPP_COMMAND_ACTION_CONTRACTS,
  MINIAPP_COMMAND_PAGE_CONTRACTS,
  MINIAPP_COMMAND_ROUTE_CONTRACTS,
  type MiniAppCommandAccessLevel,
} from '../src/contracts/miniappParityContracts.js';

const ACCESS_LEVELS: readonly MiniAppCommandAccessLevel[] = ['guest', 'authorized', 'admin'];
const REQUIRED_COMMAND_PAGE_IDS = [
  'START',
  'CALL',
  'SMS',
  'EMAIL',
  'SCRIPTS',
  'HELP',
  'MENU',
  'GUIDE',
  'HEALTH',
  'STATUS',
] as const;
const EXPECTED_READY_PAGE_IDS_BY_ROLE = {
  viewer: ['START', 'HELP', 'MENU', 'GUIDE'],
  operator: ['START', 'CALL', 'SMS', 'HELP', 'EMAIL', 'MENU', 'GUIDE', 'HEALTH'],
  admin: ['START', 'CALL', 'SMS', 'EMAIL', 'SCRIPTS', 'HELP', 'MENU', 'GUIDE', 'HEALTH', 'STATUS'],
} as const;
const EXPECTED_LOCKED_PAGE_IDS_BY_ROLE = {
  viewer: ['CALL', 'SMS', 'EMAIL', 'SCRIPTS', 'HEALTH', 'STATUS'],
  operator: ['SCRIPTS', 'STATUS'],
  admin: [],
} as const;

function fail(message: string): never {
  throw new Error(`[miniapp contract validation] ${message}`);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    fail(message);
  }
}

function assertUnique(values: readonly string[], label: string): void {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  values.forEach((value) => {
    if (seen.has(value)) {
      duplicates.add(value);
      return;
    }
    seen.add(value);
  });

  assert(duplicates.size === 0, `${label} contains duplicates: ${Array.from(duplicates).join(', ')}`);
}

function sortValues(values: readonly string[]): string[] {
  return [...values].sort();
}

function validateCustomerUsageOpenApiShape(): void {
  const contractPath = resolve(process.cwd(), '../api/contracts/customer-read.openapi.json');
  const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as {
    components?: { schemas?: Record<string, { properties?: Record<string, unknown> }> };
  };
  const schemas = contract.components?.schemas;
  const workspaceProperties = schemas?.WorkspaceUsage?.properties;
  const versionProperties = schemas?.AgentVersionUsage?.properties;
  assert(Boolean(workspaceProperties && versionProperties), 'customer usage schemas are missing from API OpenAPI contract');
  assert(
    sortValues(Object.keys(workspaceProperties!)).join(',') === sortValues(Object.keys(customerUsageContractFixture)).join(','),
    'Mini App CustomerUsage fields drifted from API WorkspaceUsage schema',
  );
  const versions = customerUsageContractFixture.by_agent_version;
  assert(versions.length > 0, 'customer usage contract fixture must include an agent version');
  assert(
    sortValues(Object.keys(versionProperties!)).join(',') === sortValues(Object.keys(versions[0])).join(','),
    'Mini App agent version usage fields drifted from API AgentVersionUsage schema',
  );
  const assertSchemaValues = (value: Record<string, unknown>, properties: Record<string, unknown>, label: string): void => {
    Object.entries(properties).forEach(([key, rawSchema]) => {
      const schema = rawSchema as { type?: string | string[] };
      const allowedTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
      const actual = value[key];
      const matches = allowedTypes.some((type) => {
        if (type === 'null') return actual === null;
        if (type === 'integer') return typeof actual === 'number' && Number.isInteger(actual);
        if (type === 'number') return typeof actual === 'number';
        if (type === 'string') return typeof actual === 'string';
        if (type === 'boolean') return typeof actual === 'boolean';
        if (type === 'array') return Array.isArray(actual);
        return false;
      });
      assert(matches, `Mini App ${label}.${key} fixture value does not match API schema`);
    });
  };
  assertSchemaValues(customerUsageContractFixture, workspaceProperties!, 'WorkspaceUsage');
  assertSchemaValues(versions[0] as unknown as Record<string, unknown>, versionProperties!, 'AgentVersionUsage');
}

function validateCustomerAuthOpenApiShape(): void {
  const contractPath = resolve(process.cwd(), '../api/contracts/customer-auth.openapi.json');
  const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as {
    paths?: Record<string, Record<string, unknown>>;
    components?: { schemas?: Record<string, { type?: string | string[]; properties?: Record<string, { $ref?: string; type?: string | string[]; const?: unknown; enum?: unknown[] }> }> };
  };
  assert(Boolean(contract.paths), 'customer authentication OpenAPI paths are missing');
  const expectedPaths = [
    '/email/verification/resend', '/email/verify', '/login', '/logout', '/password/forgot', '/password/reset', '/register', '/workspace/switch',
  ];
  assert(
    sortValues(Object.keys(contract.paths!)).join(',') === sortValues(expectedPaths).join(','),
    'Mini App customer auth routes drifted from API OpenAPI paths',
  );
  Object.values(contract.paths!).forEach((path) => {
    assert(Object.keys(path).join(',') === 'post', 'customer authentication routes must retain their documented POST methods');
  });

  const schemas = contract.components?.schemas;
  assert(Boolean(schemas), 'customer authentication OpenAPI schemas are missing');
  const fixtures: Record<string, Record<string, unknown>> = {
    CustomerUser: customerAuthContractFixture.user,
    CustomerOrganization: customerAuthContractFixture.organization,
    SessionResponse: customerAuthContractFixture.session,
    RegistrationResponse: customerAuthContractFixture.registration,
    MessageResponse: customerAuthContractFixture.message,
    LogoutResponse: customerAuthContractFixture.logout,
    WorkspaceSwitchResponse: customerAuthContractFixture.workspaceSwitch,
    WorkspaceSwitchRequest: customerAuthContractFixture.workspaceSwitchRequest,
  };
  Object.entries(fixtures).forEach(([name, value]) => {
    const properties = schemas?.[name]?.properties;
    assert(Boolean(properties), `customer authentication schema ${name} has no properties`);
    assert(
      sortValues(Object.keys(properties!)).join(',') === sortValues(Object.keys(value)).join(','),
      `Mini App ${name} fields drifted from API OpenAPI schema`,
    );
    Object.entries(properties!).forEach(([key, schema]) => {
      const actual = value[key];
      if (schema.const !== undefined) {
        assert(actual === schema.const, `Mini App ${name}.${key} fixture value differs from API schema constant`);
        return;
      }
      const referencedSchemaName = schema.$ref?.match(/^#\/components\/schemas\/([^/]+)$/)?.[1];
      const effectiveSchema = referencedSchemaName ? schemas?.[referencedSchemaName] : schema;
      const allowedTypes = Array.isArray(effectiveSchema?.type) ? effectiveSchema.type : [effectiveSchema?.type];
      const matchesType = allowedTypes.some((type) => {
        if (type === 'null') return actual === null;
        if (type === 'integer') return typeof actual === 'number' && Number.isInteger(actual);
        if (type === 'number') return typeof actual === 'number';
        if (type === 'string') return typeof actual === 'string';
        if (type === 'boolean') return typeof actual === 'boolean';
        if (type === 'array') return Array.isArray(actual);
        if (type === 'object') return actual !== null && typeof actual === 'object' && !Array.isArray(actual);
        return false;
      });
      assert(matchesType, `Mini App ${name}.${key} fixture value does not match API schema type`);
      if (schema.enum) assert(schema.enum.includes(actual), `Mini App ${name}.${key} fixture value is outside API schema enum`);
    });
  });
}

function validateCustomerWorkspaceOpenApiShape(): void {
  const contractPath = resolve(process.cwd(), '../api/contracts/customer-workspace.openapi.json');
  const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as {
    paths?: Record<string, Record<string, unknown>>;
    components?: { schemas?: Record<string, unknown> };
  };
  const expectedPaths = ['/me', '/organization/members'];
  assert(Boolean(contract.paths), 'customer workspace OpenAPI paths are missing');
  assert(
    sortValues(Object.keys(contract.paths!)).join(',') === sortValues(expectedPaths).join(','),
    'Mini App customer workspace routes drifted from API OpenAPI paths',
  );
  assert(Object.keys(contract.paths!['/me'] || {}).sort().join(',') === 'get,patch', 'customer profile route methods drifted');
  assert(Object.keys(contract.paths!['/organization/members'] || {}).sort().join(',') === 'get,post', 'customer member route methods drifted');

  const schemas = contract.components?.schemas;
  assert(Boolean(schemas), 'customer workspace OpenAPI schemas are missing');
  const fixtures: Record<string, unknown> = {
    CustomerProfileResponse: customerWorkspaceContractFixture.profile,
    CustomerMembersResponse: customerWorkspaceContractFixture.members,
    AddCustomerMemberRequest: customerWorkspaceContractFixture.addMemberRequest,
    AddCustomerMemberResponse: customerWorkspaceContractFixture.addMemberResponse,
    UpdateCustomerProfileRequest: customerWorkspaceContractFixture.updateRequest,
    UpdateCustomerProfileResponse: customerWorkspaceContractFixture.updateResponse,
  };
  const assertMatches = (schemaInput: unknown, value: unknown, label: string): void => {
    const schema = schemaInput as {
      $ref?: string;
      type?: string | string[];
      const?: unknown;
      enum?: unknown[];
      properties?: Record<string, unknown>;
      items?: unknown;
      required?: string[];
    };
    if (schema.$ref) {
      const referencedSchema = schema.$ref.match(/^#\/components\/schemas\/([^/]+)$/)?.[1];
      assert(Boolean(referencedSchema && schemas![referencedSchema]), `${label} references a missing schema`);
      assertMatches(schemas![referencedSchema!], value, label);
      return;
    }
    if (schema.const !== undefined) {
      assert(value === schema.const, `${label} fixture value differs from API schema constant`);
      return;
    }
    if (schema.enum) assert(schema.enum.includes(value), `${label} fixture value is outside API schema enum`);
    const allowedTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
    const typeMatches = allowedTypes.some((type) => {
      if (type === 'null') return value === null;
      if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
      if (type === 'number') return typeof value === 'number';
      if (type === 'string') return typeof value === 'string';
      if (type === 'boolean') return typeof value === 'boolean';
      if (type === 'array') return Array.isArray(value);
      if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
      return false;
    });
    assert(typeMatches, `${label} fixture value does not match API schema type`);
    if (Array.isArray(value) && schema.items) value.forEach((entry, index) => assertMatches(schema.items, entry, `${label}[${index}]`));
    if (schema.properties && value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const fields = value as Record<string, unknown>;
      assert(
        sortValues(Object.keys(schema.properties)).join(',') === sortValues(Object.keys(fields)).join(','),
        `${label} fields drifted from API OpenAPI schema`,
      );
      (schema.required || []).forEach((key) => assert(Object.prototype.hasOwnProperty.call(fields, key), `${label}.${key} is required by API schema`));
      Object.entries(schema.properties).forEach(([key, fieldSchema]) => assertMatches(fieldSchema, fields[key], `${label}.${key}`));
    }
  };
  Object.entries(fixtures).forEach(([name, fixture]) => {
    assert(Boolean(schemas?.[name]), `customer workspace schema ${name} is missing`);
    assertMatches(schemas![name], fixture, name);
  });
}

function validateCustomerAgentsOpenApiShape(): void {
  const contractPath = resolve(process.cwd(), '../api/contracts/customer-agents.openapi.json');
  const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as {
    paths?: Record<string, Record<string, unknown>>;
    components?: { schemas?: Record<string, Record<string, unknown>>; parameters?: Record<string, unknown> };
  };
  const expectedPaths = [
    '/agents', '/agents/{agentId}', '/agents/{agentId}/clone', '/agents/{agentId}/versions', '/agents/{agentId}/publish',
    '/agents/{agentId}/rollback', '/agents/{agentId}/preview', '/agents/{agentId}/test-call',
  ];
  assert(Boolean(contract.paths), 'customer agent OpenAPI paths are missing');
  assert(sortValues(Object.keys(contract.paths!)).join(',') === sortValues(expectedPaths).join(','), 'Mini App customer agent routes drifted from API OpenAPI paths');
  const expectedMethods: Record<string, string> = {
    '/agents': 'get,post', '/agents/{agentId}': 'delete,get,patch', '/agents/{agentId}/clone': 'post', '/agents/{agentId}/versions': 'get',
    '/agents/{agentId}/publish': 'post', '/agents/{agentId}/rollback': 'post', '/agents/{agentId}/preview': 'post', '/agents/{agentId}/test-call': 'post',
  };
  Object.entries(expectedMethods).forEach(([path, methods]) => {
    const actualMethods = Object.keys(contract.paths![path] || {}).filter((method) => ['get', 'post', 'put', 'patch', 'delete'].includes(method)).sort().join(',');
    assert(actualMethods === methods, `customer agent methods drifted for ${path}`);
  });

  const schemas = contract.components?.schemas;
  assert(Boolean(schemas), 'customer agent OpenAPI schemas are missing');
  const assertMatches = (rawSchema: unknown, value: unknown, label: string): void => {
    const schema = rawSchema as {
      $ref?: string; anyOf?: unknown[]; type?: string | string[]; const?: unknown; enum?: unknown[];
      properties?: Record<string, unknown>; required?: string[]; items?: unknown; additionalProperties?: unknown;
    };
    if (schema.$ref) {
      const name = schema.$ref.match(/^#\/components\/schemas\/([^/]+)$/)?.[1];
      assert(Boolean(name && schemas![name]), `${label} references a missing customer agent schema`);
      assertMatches(schemas![name!], value, label);
      return;
    }
    if (schema.anyOf) {
      assert(schema.anyOf.some((candidate) => { try { assertMatches(candidate, value, label); return true; } catch { return false; } }), `${label} does not match any API schema variant`);
      return;
    }
    if (schema.const !== undefined) assert(value === schema.const, `${label} differs from API schema constant`);
    if (schema.enum) assert(schema.enum.includes(value), `${label} is outside API schema enum`);
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (schema.type) {
      const matches = types.some((type) => type === 'null' ? value === null
        : type === 'string' ? typeof value === 'string'
          : type === 'boolean' ? typeof value === 'boolean'
            : type === 'integer' ? typeof value === 'number' && Number.isInteger(value)
              : type === 'number' ? typeof value === 'number'
                : type === 'array' ? Array.isArray(value)
                  : type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) : false);
      assert(matches, `${label} does not match API schema type`);
    }
    if (Array.isArray(value) && schema.items) value.forEach((item, index) => assertMatches(schema.items, item, `${label}[${index}]`));
    if (schema.properties && value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      (schema.required || []).forEach((key) => assert(Object.prototype.hasOwnProperty.call(record, key), `${label}.${key} is required by API schema`));
      Object.entries(record).forEach(([key, fieldValue]) => {
        if (schema.properties![key]) assertMatches(schema.properties![key], fieldValue, `${label}.${key}`);
        else if (schema.additionalProperties === false) assert(false, `${label}.${key} is not allowed by API schema`);
        else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') assertMatches(schema.additionalProperties, fieldValue, `${label}.${key}`);
      });
    }
  };
  const fixtures: Record<string, unknown> = {
    CustomerAgentResponse: customerAgentsContractFixture.agentResponse,
    CustomerAgentVersionsResponse: customerAgentsContractFixture.versionsResponse,
    CustomerAgentPreviewResponse: customerAgentsContractFixture.previewResponse,
    CreateCustomerAgentRequest: customerAgentsContractFixture.createRequest,
  };
  Object.entries(fixtures).forEach(([name, fixture]) => assertMatches(schemas![name], fixture, name));
  const ifMatch = contract.components?.parameters?.CustomerAgentIfMatch as { required?: boolean } | undefined;
  assert(ifMatch?.required === true, 'Mini App agent updates must retain the required If-Match precondition');
}

function validateRoleResolution(): void {
  assert(resolveAccessLevelFromRole('admin') === 'admin', 'admin role should resolve to admin access');
  assert(resolveAccessLevelFromRole('operator') === 'authorized', 'non-viewer roles should resolve to authorized access');
  assert(resolveAccessLevelFromRole('viewer') === 'guest', 'viewer role should resolve to guest access');
  assert(resolveAccessLevelFromRole('') === 'guest', 'empty role should resolve to guest access');
  assert(normalizeSessionRoleKey('admin') === 'admin', 'admin should normalize to admin session role');
  assert(normalizeSessionRoleKey('operator') === 'operator', 'operator should normalize to operator session role');
  assert(normalizeSessionRoleKey('viewer') === 'viewer', 'viewer should normalize to viewer session role');
  assert(normalizeSessionRoleKey('guest') === 'viewer', 'guest should normalize to viewer session role');
}

function validateCatalogShape(): void {
  const contractIds = Object.keys(MINIAPP_COMMAND_PAGE_CONTRACTS);
  const contractIdSet = new Set(contractIds);
  const actionIdSet = new Set(Object.keys(MINIAPP_COMMAND_ACTION_CONTRACTS));

  REQUIRED_COMMAND_PAGE_IDS.forEach((pageId) => {
    assert(contractIdSet.has(pageId), `required command page "${pageId}" is missing from page contracts`);
    assert(pageId in MINIAPP_COMMAND_ROUTE_CONTRACTS, `required command page "${pageId}" is missing from route contracts`);
    assert(pageId in MINIAPP_COMMAND_ACTION_CONTRACTS, `required command page "${pageId}" is missing from action contracts`);
  });

  ACCESS_LEVELS.forEach((accessLevel) => {
    const catalog = getCatalogEntries(accessLevel);

    assert(catalog.length === contractIds.length, `${accessLevel} catalog size drifted from command page contracts`);
    assertUnique(catalog.map((entry) => entry.id), `${accessLevel} catalog ids`);
    assertUnique(catalog.map((entry) => entry.title), `${accessLevel} catalog titles`);

    catalog.forEach((entry) => {
      const pageContract = MINIAPP_COMMAND_PAGE_CONTRACTS[entry.id];
      const actionContract = MINIAPP_COMMAND_ACTION_CONTRACTS[entry.id];
      const routeContract = MINIAPP_COMMAND_ROUTE_CONTRACTS[entry.id];

      assert(Boolean(entry.glyph.trim()), `catalog entry "${entry.id}" is missing a glyph`);
      assert(entry.summary === pageContract.summary, `catalog entry "${entry.id}" summary drifted from page contract`);
      assert(entry.routePath === routeContract, `catalog entry "${entry.id}" route drifted from route contract`);
      assert(entry.routePath === actionContract.routePath, `catalog entry "${entry.id}" route drifted from action contract`);
      assert(entry.title === resolveCommandPageTitle(entry.id), `catalog entry "${entry.id}" title drifted from title resolver`);
      assert(entry.availability === actionContract.availability, `catalog entry "${entry.id}" availability drifted from action contract`);
      assert(
        entry.hasCommandAccess === hasCommandPageAccess(actionContract.minAccess, accessLevel),
        `catalog entry "${entry.id}" access drifted from action contract`,
      );
      assert(
        entry.isAvailable === (Boolean(entry.routePath) && entry.hasCommandAccess),
        `catalog entry "${entry.id}" availability flag drifted from route/access state`,
      );
    });
  });

  Object.entries(MINIAPP_COMMAND_PAGE_CONTRACTS).forEach(([pageId, pageContract]) => {
    assertUnique(pageContract.actionIds, `${pageId} action ids`);
    pageContract.actionIds.forEach((actionId) => {
      assert(
        actionIdSet.has(actionId),
        `page contract "${pageId}" references missing action "${actionId}"`,
      );
    });
  });
}

function validateAccessMonotonicity(): void {
  const guestCatalog = getCatalogEntries('guest');
  const authorizedCatalog = getCatalogEntries('authorized');
  const adminCatalog = getCatalogEntries('admin');

  const byId = (catalog: ReturnType<typeof getCatalogEntries>) =>
    Object.fromEntries(catalog.map((entry) => [entry.id, entry])) as Record<
      (typeof guestCatalog)[number]['id'],
      (typeof guestCatalog)[number]
    >;

  const guestById = byId(guestCatalog);
  const authorizedById = byId(authorizedCatalog);
  const adminById = byId(adminCatalog);

  REQUIRED_COMMAND_PAGE_IDS.forEach((pageId) => {
    assert(adminById[pageId].isAvailable, `required page "${pageId}" should be available for admin inventory`);
  });

  Object.keys(MINIAPP_COMMAND_PAGE_CONTRACTS).forEach((pageId) => {
    const id = pageId as keyof typeof MINIAPP_COMMAND_PAGE_CONTRACTS;
    const guestVisible = guestById[id].isAvailable;
    const authorizedVisible = authorizedById[id].isAvailable;
    const adminVisible = adminById[id].isAvailable;

    assert(!guestVisible || authorizedVisible, `page "${id}" is visible to guests but hidden from authorized users`);
    assert(!authorizedVisible || adminVisible, `page "${id}" is visible to authorized users but hidden from admins`);
  });
}

function validateAccessExperience(): void {
  (['guest', 'authorized', 'admin'] as const).forEach((accessLevel) => {
    const homeCopy = HOME_ACCESS_COPY[accessLevel];
    const launcherCopy = LAUNCHER_ACCESS_COPY[accessLevel];

    assert(Boolean(homeCopy.title.trim()), `${accessLevel} home access title is empty`);
    assert(Boolean(homeCopy.description.trim()), `${accessLevel} home access description is empty`);
    assert(Boolean(launcherCopy.title.trim()), `${accessLevel} launcher title is empty`);
    assert(Boolean(launcherCopy.description.trim()), `${accessLevel} launcher description is empty`);
    assert(Boolean(launcherCopy.unlockedLabel.trim()), `${accessLevel} launcher unlocked label is empty`);
    assert(Boolean(launcherCopy.lockedLabel.trim()), `${accessLevel} launcher locked label is empty`);
  });

  (['admin', 'operator', 'viewer'] as const).forEach((roleKey) => {
    const summary = resolveCommandAccessSummary(roleKey);
    const launcherInventory = resolveLauncherCommandInventory(roleKey);
    const expectedReadyIds = EXPECTED_READY_PAGE_IDS_BY_ROLE[roleKey];
    const expectedLockedIds = EXPECTED_LOCKED_PAGE_IDS_BY_ROLE[roleKey];
    const actualReadyIds = summary.readyCommandPages.map((page) => page.id);
    const actualLockedIds = summary.lockedCommandPages.map((page) => page.id);

    assert(summary.roleKey === roleKey, `${roleKey} summary role key drifted`);
    assert(
      summary.commandPages.length === getCatalogEntries(summary.commandAccessLevel).length,
      `${roleKey} summary catalog length drifted`,
    );
    assert(
      summary.readyCommandPages.length + summary.lockedCommandPages.length === summary.commandPages.length,
      `${roleKey} summary counts do not reconcile`,
    );
    assert(
      sortValues(actualReadyIds).join(',') === sortValues(expectedReadyIds).join(','),
      `${roleKey} ready inventory drifted: expected [${expectedReadyIds.join(', ')}], received [${actualReadyIds.join(', ')}]`,
    );
    assert(
      sortValues(actualLockedIds).join(',') === sortValues(expectedLockedIds).join(','),
      `${roleKey} locked inventory drifted: expected [${expectedLockedIds.join(', ')}], received [${actualLockedIds.join(', ')}]`,
    );
    assert(
      summary.nextUnlockLabel === (summary.lockedCommandPages[0]?.title || 'Everything available'),
      `${roleKey} next unlock label drifted from locked inventory`,
    );
    assert(
      launcherInventory.filteredCommandPages.length === summary.commandPages.length,
      `${roleKey} launcher inventory drifted from command catalog length`,
    );
    assert(
      launcherInventory.matchedCount === summary.commandPages.length,
      `${roleKey} launcher matched count drifted without search`,
    );
    assert(
      launcherInventory.matchedReadyCount === summary.readyCommandPages.length,
      `${roleKey} launcher ready count drifted without search`,
    );
    assert(
      launcherInventory.matchedLockedCount === summary.lockedCommandPages.length,
      `${roleKey} launcher locked count drifted without search`,
    );
    assert(
      sortValues(launcherInventory.filteredReadyCommandPages.map((page) => page.id)).join(',')
      === sortValues(expectedReadyIds).join(','),
      `${roleKey} launcher ready inventory drifted`,
    );
    assert(
      sortValues(launcherInventory.filteredLockedCommandPages.map((page) => page.id)).join(',')
      === sortValues(expectedLockedIds).join(','),
      `${roleKey} launcher locked inventory drifted`,
    );
    assert(Boolean(ROLE_SUPPORT_COPY[roleKey].trim()), `${roleKey} support copy is empty`);
    assert(SUPPORT_LINKS_BY_ROLE[roleKey].length > 0, `${roleKey} support links are missing`);
    SUPPORT_LINKS_BY_ROLE[roleKey].forEach((link, index) => {
      assert(Boolean(link.title.trim()), `${roleKey} support link ${index + 1} title is empty`);
      assert(Boolean(link.description.trim()), `${roleKey} support link ${index + 1} description is empty`);
      assert(Boolean(link.to.trim()), `${roleKey} support link ${index + 1} route is empty`);
    });
  });

  assert(describeSessionIdentityLabel('admin') === 'Admin session', 'admin identity label drifted');
  assert(describeSessionIdentityLabel('operator') === 'Authorized session', 'operator identity label drifted');
  assert(describeSessionIdentityLabel('viewer') === 'Preview session', 'viewer identity label drifted');
  assert(describeSessionRole('admin') === 'Admin access', 'admin access label drifted');
  assert(describeSessionRole('operator') === 'Authorized access', 'operator access label drifted');
  assert(describeSessionRole('viewer') === 'Preview access', 'viewer access label drifted');
  assert(
    describeSessionSource('viewer', 'dev_fixture') === 'Fixture session with preview-only command coverage',
    'viewer fixture source label drifted',
  );
  assert(
    describeSessionSource('operator', 'live_session') === 'Signed in for day-to-day workflow execution',
    'operator live source label drifted',
  );

  const viewerSearchInventory = resolveLauncherCommandInventory('viewer', 'call');
  assert(
    viewerSearchInventory.matchedCount === 1 && viewerSearchInventory.filteredLockedCommandPages[0]?.id === 'CALL',
    'viewer launcher search for "call" should isolate the locked Call page',
  );
  const adminSearchInventory = resolveLauncherCommandInventory('admin', 'status');
  assert(
    adminSearchInventory.matchedCount === 1 && adminSearchInventory.filteredReadyCommandPages[0]?.id === 'STATUS',
    'admin launcher search for "status" should isolate the ready Status page',
  );
}

function main(): void {
  validateCustomerUsageOpenApiShape();
  validateCustomerAuthOpenApiShape();
  validateCustomerWorkspaceOpenApiShape();
  validateCustomerAgentsOpenApiShape();
  validateRoleResolution();
  validateCatalogShape();
  validateAccessMonotonicity();
  validateAccessExperience();

  const adminCatalog = getCatalogEntries('admin');
  const visibleTitles = adminCatalog
    .filter((entry) => entry.isAvailable)
    .map((entry) => `${entry.title} (${entry.routePath})`)
    .join(', ');

  console.log(`Validated ${adminCatalog.length} command pages. Admin inventory: ${visibleTitles}`);
}

main();
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { customerUsageContractFixture } from '../src/contracts/customerUsageContractFixture.js';
import { customerAuthContractFixture } from '../src/contracts/customerAuthContractFixture.js';
import { customerWorkspaceContractFixture } from '../src/contracts/customerWorkspaceContractFixture.js';
import { customerAgentsContractFixture } from '../src/contracts/customerAgentsContractFixture.js';
