// Loads the content scripts in manifest order, as Chrome does, and returns the shared lib.
const fs = require('node:fs');
const path = require('node:path');

const extension = path.join(__dirname, '..', '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
for (const file of manifest.content_scripts[0].js) require(path.join(extension, file));

module.exports = globalThis.__endpointTracerLib;
