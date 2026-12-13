import crypto from 'node:crypto';

const ENVELOPE_PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const KEY_BYTES = 32;

export const MASKED_CREDENTIAL_PLACEHOLDER = '••••••••';

export const ENCRYPTED_SYSTEM_SETTING_FIELDS = [
	'openAiApiKey',
	'smtpPass',
	'googleMapsApiKey',
	'bullhornUsername',
	'bullhornPassword',
	'bullhornClientId',
	'bullhornClientSecret',
	'objectStorageAccessKeyId',
	'objectStorageSecretAccessKey'
];

export const SECRET_UI_MASKED_FIELDS = new Set([
	'openAiApiKey',
	'smtpPass',
	'googleMapsApiKey',
	'bullhornPassword',
	'bullhornClientSecret',
	'objectStorageSecretAccessKey'
]);

export class CredentialEncryptionError extends Error {
	constructor(message, reason = 'encryption_error', statusCode = 400) {
		super(message);
		this.name = 'CredentialEncryptionError';
		this.reason = reason;
		this.statusCode = statusCode;
	}
}

export function isEncryptedCredential(value) {
	return typeof value === 'string' && value.trim().startsWith(ENVELOPE_PREFIX);
}

export function isMaskedCredentialPlaceholder(value) {
	return typeof value === 'string' && value.trim() === MASKED_CREDENTIAL_PLACEHOLDER;
}

export function resolveEncryptionKey(explicitKey = process.env.APP_ENCRYPTION_KEY) {
	const raw = String(explicitKey || '').trim();
	if (!raw) {
		return {
			ok: false,
			reason: 'missing',
			error: 'APP_ENCRYPTION_KEY is not configured. Set a 32-byte key (64 hex chars or base64) to store integration credentials securely.'
		};
	}

	if (/^[0-9a-fA-F]{64}$/.test(raw)) {
		return {
			ok: true,
			key: Buffer.from(raw, 'hex')
		};
	}

	// Accept standard base64 or base64url that decodes cleanly to 32 bytes.
	if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw) && !raw.includes(' ')) {
		const normalizedBase64 = raw.replace(/-/g, '+').replace(/_/g, '/');
		try {
			const decoded = Buffer.from(normalizedBase64, 'base64');
			if (decoded.length === KEY_BYTES) {
				return { ok: true, key: decoded };
			}
		} catch {
			// Fall through to invalid error below.
		}
	}

	return {
		ok: false,
		reason: 'invalid',
		error: 'APP_ENCRYPTION_KEY is invalid. Expected 64 hex characters or a base64-encoded 32-byte key.'
	};
}

export function encryptCredential(value, { explicitKey } = {}) {
	const normalized = value == null ? '' : String(value).trim();
	if (!normalized) return null;

	if (isEncryptedCredential(normalized)) {
		// Validate that the existing envelope is decryptable with the active key rather than double-encrypting.
		decryptCredentialStrict(normalized, { explicitKey });
		return normalized;
	}

	const resolved = resolveEncryptionKey(explicitKey);
	if (!resolved.ok) {
		throw new CredentialEncryptionError(resolved.error, resolved.reason, 400);
	}

	const iv = crypto.randomBytes(IV_BYTES);
	const cipher = crypto.createCipheriv('aes-256-gcm', resolved.key, iv);
	const ciphertext = Buffer.concat([cipher.update(normalized, 'utf8'), cipher.final()]);
	const authTag = cipher.getAuthTag();

	return `${ENVELOPE_PREFIX}${iv.toString('base64url')}:${authTag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function inspectEncryptedCredential(value, { explicitKey } = {}) {
	const normalized = value == null ? '' : String(value).trim();
	if (!normalized) {
		return { value: '', encrypted: false, legacyPlaintext: false, ok: true, reason: null, error: null };
	}

	if (!isEncryptedCredential(normalized)) {
		return {
			value: normalized,
			encrypted: false,
			legacyPlaintext: true,
			ok: true,
			reason: null,
			error: null
		};
	}

	const payload = normalized.slice(ENVELOPE_PREFIX.length);
	const parts = payload.split(':');
	if (parts.length !== 3) {
		return {
			value: '',
			encrypted: true,
			legacyPlaintext: false,
			ok: false,
			reason: 'malformed',
			error: 'Encrypted credential envelope is malformed.'
		};
	}

	const [ivB64, tagB64, cipherB64] = parts;
	let iv;
	let authTag;
	let ciphertext;
	try {
		iv = Buffer.from(ivB64, 'base64url');
		authTag = Buffer.from(tagB64, 'base64url');
		ciphertext = Buffer.from(cipherB64, 'base64url');
	} catch {
		return {
			value: '',
			encrypted: true,
			legacyPlaintext: false,
			ok: false,
			reason: 'malformed',
			error: 'Encrypted credential encoding is invalid.'
		};
	}

	if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES || ciphertext.length === 0) {
		return {
			value: '',
			encrypted: true,
			legacyPlaintext: false,
			ok: false,
			reason: 'malformed',
			error: 'Encrypted credential metadata is invalid.'
		};
	}

	const resolved = resolveEncryptionKey(explicitKey);
	if (!resolved.ok) {
		return {
			value: '',
			encrypted: true,
			legacyPlaintext: false,
			ok: false,
			reason: resolved.reason,
			error: resolved.error
		};
	}

	try {
		const decipher = crypto.createDecipheriv('aes-256-gcm', resolved.key, iv);
		decipher.setAuthTag(authTag);
		const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
		return {
			value: plaintext,
			encrypted: true,
			legacyPlaintext: false,
			ok: true,
			reason: null,
			error: null
		};
	} catch {
		return {
			value: '',
			encrypted: true,
			legacyPlaintext: false,
			ok: false,
			reason: 'decrypt_failed',
			error: 'Failed to decrypt credential with APP_ENCRYPTION_KEY.'
		};
	}
}

export function decryptCredential(value, options) {
	return inspectEncryptedCredential(value, options).value;
}

export function decryptCredentialStrict(value, options) {
	const result = inspectEncryptedCredential(value, options);
	if (!result.ok) {
		throw new CredentialEncryptionError(result.error, result.reason, 500);
	}
	return result.value;
}

export function decryptSystemSettingRecord(setting) {
	if (!setting || typeof setting !== 'object') return setting;
	const decrypted = { ...setting };
	for (const field of ENCRYPTED_SYSTEM_SETTING_FIELDS) {
		if (Object.prototype.hasOwnProperty.call(decrypted, field)) {
			const rawValue = decrypted[field];
			decrypted[field] = rawValue == null ? null : decryptCredential(rawValue) || null;
		}
	}
	return decrypted;
}
