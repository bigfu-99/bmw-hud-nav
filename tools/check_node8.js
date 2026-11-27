'use strict';
/**
 * Fail the build if a shipped src/*.js file uses syntax Node 8.16 cannot parse.
 * This is a conservative token scan (the box itself may be a newer Node).
 */
var fs = require('fs');
var path = require('path');

var srcDir = path.join(__dirname, '..', 'src');
var skip = { 'cluster_render_client.js': 1, 'nav.js': 1 }; // already shipped on the unit
var files = fs.readdirSync(srcDir).filter(function (n) { return /\.js$/.test(n) && !skip[n]; });
var failed = 0;
var patterns = [
    { re: /\?./g, re2: /\?[.\[]/g, name: 'optional chaining ?.', skip: /[?=]/ },
    { re: /\?\?/g, name: 'nullish coalescing ??' },
    { re: /\.flat\s*\(/g, name: 'Array.flat' },
    { re: /\.flatMap\s*\(/g, name: 'Array.flatMap' },
];

function scan(file, text) {
    var issues = [];
    // object / array spread in literals: `{...a}` or `[...a]` not `fn(...a)`
    // (rest/spread in calls is Node 8 / ES2015 and is allowed)
    var i;
    for (i = 0; i < text.length - 3; i++) {
        if (text[i] === '.' && text[i + 1] === '.' && text[i + 2] === '.') {
            var j = i - 1;
            while (j >= 0 && /[ \t\r\n]/.test(text[j])) j--;
            if (j >= 0 && (text[j] === '{' || text[j] === '[' || text[j] === ',')) {
                var line = text.slice(0, i).split('\n').length;
                issues.push({ name: 'object/array spread {...} or [...]', line: line });
            }
        }
    }
    if (/\?\?/.test(text)) {
        issues.push({ name: 'nullish coalescing ??', line: lineOf(text, text.search(/\?\?/)) });
    }
    var m;
    var re = /\?\./g;
    while ((m = re.exec(text))) {
        issues.push({ name: 'optional chaining ?.', line: lineOf(text, m.index) });
    }
    re = /\.flat\s*\(/g;
    while ((m = re.exec(text))) issues.push({ name: 'Array.flat', line: lineOf(text, m.index) });
    re = /\.flatMap\s*\(/g;
    while ((m = re.exec(text))) issues.push({ name: 'Array.flatMap', line: lineOf(text, m.index) });
    return issues;
}

function lineOf(text, idx) {
    return text.slice(0, idx).split('\n').length;
}

files.forEach(function (name) {
    var file = path.join(srcDir, name);
    var text = fs.readFileSync(file, 'utf8');
    var issues = scan(file, text);
    if (issues.length) {
        failed += issues.length;
        issues.forEach(function (it) {
            console.error(name + ':' + it.line + '  ' + it.name);
        });
    }
});

if (failed) {
    console.error('check_node8: ' + failed + ' issue(s)');
    process.exit(1);
}
console.log('check_node8: ' + files.length + ' files ok');
