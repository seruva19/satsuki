import { createSatsuki, createCheckpointPromptRegistry } from '../index.js';
const checkpointProfiles = createCheckpointPromptRegistry();
createSatsuki({ checkpointProfiles, requestPolicy: request => ({ allowed: request.length > 0 }) });
// @ts-expect-error a host request policy must be callable
createSatsuki({ requestPolicy: true });
// @ts-expect-error the registry must expose the validated registry API
createSatsuki({ checkpointProfiles: {} });
