const fs = require('fs');
const path = require('path');
const english = require('../loc/en.json');

const sources = ['components', 'screen', 'blue_modules', 'class', 'hooks', 'helpers', 'navigation', 'typings', 'loc'];
const used = new Set();

function scan(file) {
  if (!/\.[jt]sx?$/.test(file) || /\.(generated|min)\./.test(file)) return;
  const contents = fs.readFileSync(file, 'utf8');
  for (const match of contents.matchAll(/\bloc\.\w+\.\w+/g)) used.add(match[0]);
}

function scanDirectory(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) scanDirectory(file);
    else scan(file);
  }
}

function checkKeys(object, prefix) {
  for (const [key, value] of Object.entries(object)) {
    const name = `${prefix}.${key}`;
    if (value && typeof value === 'object') checkKeys(value, name);
    else if (!used.has(name)) {
      console.log('Unused loc key: ' + name);
      process.exitCode = 1;
    }
  }
}

for (const directory of sources) scanDirectory(directory);
for (const file of fs.readdirSync('.')) scan(file);
// The balance formatters index these by XnaUnit.
used.add('loc.units.XNA');
used.add('loc.units.sats');
checkKeys(english, 'loc');
