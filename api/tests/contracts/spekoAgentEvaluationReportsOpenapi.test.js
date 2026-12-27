'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/speko-agent-evaluation-reports.openapi.json');
const { app, __testables } = require('../../app');

describe('SPEKO agent evaluation reports OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'speko-agent-evaluation-reports');

  function findRoute() {
    const stack = app._router?.stack || app.router?.stack || [];
    return stack.find((layer) => layer.route?.path === '/admin/speko/agents/:agentId/evaluation-reports'
      && layer.route.methods?.get)?.route;
  }

  it('documents authenticated bounded numeric-offset paging and unverified report provenance', () => {
    const route = findRoute();
    assert.ok(route);
    assert.equal(route.stack[0]?.handle?.name, 'requireAdminToken');
    const operation = contract.paths['/admin/speko/agents/{agentId}/evaluation-reports'].get;
    assert.equal(operation.operationId, 'listSpekoAgentEvaluationReports');
    assert.equal(operation.parameters[2].description, 'Numeric offset cursor, from 0 through 5000.');
    const validate = ajv.getSchema('speko-agent-evaluation-reports#/components/schemas/SpekoAgentEvaluationReportsResponse');
    assert.equal(validate({
      success: true,
      reports: [{
        report_id: 'report-1', agent_id: 'agent-1', target: 'draft', version_number: 4,
        outcome: 'passed', source: 'operator_report', reported_at: '2026-12-27T00:00:00Z',
        verified_by_speko: false, provenance: 'operator_attested', verification_status: 'unverified',
        suite_id: null, run_id: null, test_case_ids: [],
      }],
      next_cursor: '1',
    }), true);
  });

  it('returns the bounded page for the exact agent/version and numeric offset', async () => {
    const route = findRoute();
    const handler = route.stack.at(-1).handle;
    let query;
    const reportRow = (reportId, agentId) => ({
      status: 'passed', timestamp: `2026-12-27T00:00:0${reportId.slice(-1)}.000Z`,
      details: JSON.stringify({
        report_id: reportId, agent_id: agentId, target: 'draft', version_number: 4,
        source: 'operator_report', suite_id: null, run_id: null, test_case_ids: [], actor_id: 'hidden-actor',
      }),
    });
    __testables.setDbForTests({ db: {
      all(sql, values, callback) {
        query = { sql, values };
        callback(null, [reportRow('report-1', 'agent-1'), reportRow('report-other', 'agent-2'),
          reportRow('report-2', 'agent-1'), reportRow('report-3', 'agent-1')]);
      },
    } });
    let body;
    let cacheControl;
    const response = {
      set(name, value) { if (name === 'Cache-Control') cacheControl = value; return this; },
      status(code) { this.statusCode = code; return this; },
      json(value) { body = value; return this; },
    };
    try {
      await handler({ params: { agentId: 'agent-1' }, query: { version_number: '4', cursor: '1', limit: '1' } }, response);
    } finally {
      __testables.setDbForTests(null);
    }

    assert.deepEqual(query.values, ['speko_agent_evaluation', 500]);
    assert.equal(cacheControl, 'no-store');
    assert.deepEqual(body.reports.map((report) => report.report_id), ['report-2']);
    assert.equal(body.next_cursor, '2');
    assert.equal(body.reports[0].verified_by_speko, false);
    assert.equal(body.reports[0].provenance, 'operator_attested');
    assert.equal(body.reports[0].actor_id, undefined);
    assert.equal(ajv.getSchema('speko-agent-evaluation-reports#/components/schemas/SpekoAgentEvaluationReportsResponse')(body), true);
  });
});
