#!/usr/bin/env node

import './load-env.cjs';
import { PrismaClient } from '@prisma/client';
import {
	ENCRYPTED_SYSTEM_SETTING_FIELDS,
	encryptCredential,
	isEncryptedCredential,
	resolveEncryptionKey
} from '../lib/credential-encryption.js';

async function main() {
	const keyStatus = resolveEncryptionKey();
	if (!keyStatus.ok) {
		console.error(`[encrypt-credentials] ${keyStatus.error}`);
		process.exit(1);
	}

	const prisma = new PrismaClient();
	try {
		const settings = await prisma.systemSetting.findMany({ orderBy: { id: 'asc' } });
		let updatedRows = 0;
		let encryptedFields = 0;

		for (const setting of settings) {
			const updates = {};
			for (const field of ENCRYPTED_SYSTEM_SETTING_FIELDS) {
				const raw = setting[field];
				if (typeof raw !== 'string' || !raw.trim()) continue;
				if (isEncryptedCredential(raw)) continue;
				updates[field] = encryptCredential(raw);
				encryptedFields += 1;
			}
			if (Object.keys(updates).length > 0) {
				await prisma.systemSetting.update({
					where: { id: setting.id },
					data: updates
				});
				updatedRows += 1;
			}
		}

		console.log(
			`[encrypt-credentials] Completed. Rows updated: ${updatedRows}, fields encrypted: ${encryptedFields}.`
		);
	} finally {
		await prisma.$disconnect();
	}
}

main().catch((error) => {
	console.error('[encrypt-credentials] Failed:', error?.message || error);
	process.exit(1);
});
