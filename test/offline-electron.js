'use strict';

// Under plain Node, requiring Electron 45 downloads its executable on first use.
// Unit tests supply their own doubles and should never launch or install Electron.
const id = require.resolve('electron');
require.cache[id] = { id, filename: id, loaded: true, exports: {} };
