// SPDX-License-Identifier: Apache-2.0
import { adaptivePaths, adaptiveEnabled, readAdaptiveState } from './adaptive-state.uc';

const paths = adaptivePaths();
const state = adaptiveEnabled(paths) && readAdaptiveState(paths);
return !!state && (state.shed == 1 || state.bucket == 'hot');
