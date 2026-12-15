'use strict';

function buildCallScriptSimulationRequest(id, variables = {}, version = null) {
  return {
    method: 'post',
    url: `/api/call-scripts/${id}/simulate`,
    params: version ? { version } : undefined,
    data: { variables },
  };
}

module.exports = {
  buildCallScriptSimulationRequest,
};
