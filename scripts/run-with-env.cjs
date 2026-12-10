#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');

const args = process.argv.slice(2);
const envUpdates = {};
let cmdIndex = 0;

while (cmdIndex < args.length) {
	const arg = args[cmdIndex];
	if (arg === '--') {
		cmdIndex += 1;
		break;
	}
	const eqIndex = arg.indexOf('=');
	if (eqIndex > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(arg.slice(0, eqIndex))) {
		envUpdates[arg.slice(0, eqIndex)] = arg.slice(eqIndex + 1);
		cmdIndex += 1;
		continue;
	}
	break;
}

const command = args[cmdIndex];
const commandArgs = args.slice(cmdIndex + 1);

if (!command) {
	console.error('Usage: node scripts/run-with-env.cjs [KEY=VALUE ...] <command> [args...]');
	process.exit(1);
}

function quoteWinArg(value) {
	const str = String(value);
	if (!/[\s"&|<>()^%!]/u.test(str) && str.length > 0) {
		return str;
	}
	return `"${str.replace(/"/g, '\\"')}"`;
}

const childEnv = {
	...process.env,
	...envUpdates
};

const result =
	process.platform === 'win32'
		? spawnSync(
				process.env.ComSpec || 'cmd.exe',
				['/d', '/s', '/c', `"${[command, ...commandArgs].map(quoteWinArg).join(' ')}"`],
				{
					stdio: 'inherit',
					env: childEnv,
					windowsVerbatimArguments: true
				}
			)
		: spawnSync(command, commandArgs, {
				stdio: 'inherit',
				env: childEnv
			});

if (result.error) {
	console.error(result.error.message || result.error);
	process.exit(1);
}

process.exit(typeof result.status === 'number' ? result.status : 0);
