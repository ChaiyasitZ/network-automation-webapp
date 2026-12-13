// Backward-compatible wrapper delegating to DeploymentService (Milestone 5 refactor)
import { deployConfiguration } from './DeploymentService.js';

export function executeConfigurationDeploy(params) {
  return deployConfiguration(params);
}

export default {
  executeConfigurationDeploy,
};
