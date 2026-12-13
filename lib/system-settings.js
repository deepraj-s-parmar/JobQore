import { prisma } from './prisma.js';
import { DEFAULT_THEME_KEY, normalizeThemeKey } from './theme-options.cjs';
import { getIntegrationOperationFlags } from './integration-operations.js';
import {
	decryptCredential,
	decryptSystemSettingRecord,
	MASKED_CREDENTIAL_PLACEHOLDER
} from './credential-encryption.js';

export const DEFAULT_SITE_NAME = 'JobQore';
export const DEFAULT_SITE_LOGO_URL = '/branding/jobqore-logo.svg';
export const DEFAULT_SITE_LOGO_DARK_URL = '/branding/jobqore-logo-light.svg';
export const DEFAULT_OPENAI_RESUME_MODEL = 'gpt-6-luna';
export const DEFAULT_API_ERROR_LOG_RETENTION_DAYS = 90;
export const DEFAULT_CAREER_HERO_TITLE = 'Find your next placement opportunity.';
export const DEFAULT_CAREER_HERO_BODY =
	'Explore active roles across healthcare, technology, and professional services. Apply directly through the listing in under two minutes.';

const INTEGRATION_SETTINGS_CACHE_TTL_MS = 30_000;
const NEXT_PHASE_PRODUCTION_BUILD = 'phase-production-build';

let integrationSettingsCache = null;
let integrationSettingsCacheAt = 0;
let integrationSettingsPromise = null;

function asTrimmedString(value) {
	if (typeof value !== 'string') return '';
	return value.trim();
}

function toBoolean(value, fallback = false) {
	if (typeof value !== 'string') return fallback;
	const normalized = value.trim().toLowerCase();
	if (!normalized) return fallback;
	if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
	if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
	return fallback;
}

function toNullablePort(value) {
	const parsed = Number.parseInt(String(value ?? '').trim(), 10);
	if (!Number.isInteger(parsed) || parsed <= 0) return null;
	return parsed;
}

function toBooleanFlag(value, fallback = false) {
	return typeof value === 'boolean' ? value : fallback;
}

export function serializeSystemBranding(setting) {
	const siteName = String(setting?.siteName || '').trim() || DEFAULT_SITE_NAME;
	const hasCustomLogo = Boolean(setting?.logoStorageKey);
	const aiAvailable = Boolean(decryptCredential(setting?.openAiApiKey));
	const logoVersion = setting?.updatedAt ? new Date(setting.updatedAt).getTime() : Date.now();
	const logoUrl = hasCustomLogo
		? `/api/system-settings/logo?v=${logoVersion}`
		: DEFAULT_SITE_LOGO_URL;

	return {
		siteName,
		siteTitle: siteName,
		logoUrl,
		themeKey: normalizeThemeKey(setting?.themeKey || DEFAULT_THEME_KEY),
		careerSiteEnabled: toBooleanFlag(setting?.careerSiteEnabled, false),
		clientPortalEnabled: toBooleanFlag(setting?.clientPortalEnabled, true),
		careerHeroTitle: asTrimmedString(setting?.careerHeroTitle) || DEFAULT_CAREER_HERO_TITLE,
		careerHeroBody: asTrimmedString(setting?.careerHeroBody) || DEFAULT_CAREER_HERO_BODY,
		aiAvailable,
		hasCustomLogo,
		updatedAt: setting?.updatedAt || null
	};
}

function maskConfiguredSecret(decryptedValue) {
	return asTrimmedString(decryptedValue) ? MASKED_CREDENTIAL_PLACEHOLDER : '';
}

export function serializeAdminSystemSettings(setting) {
	const resolved = decryptSystemSettingRecord(setting);
	const siteName = asTrimmedString(resolved?.siteName) || DEFAULT_SITE_NAME;
	const openAiApiKey = asTrimmedString(resolved?.openAiApiKey);
	const googleMapsApiKey = asTrimmedString(resolved?.googleMapsApiKey);
	const smtpPass = asTrimmedString(resolved?.smtpPass);
	const objectStorageSecretAccessKey = asTrimmedString(resolved?.objectStorageSecretAccessKey);
	const aiAvailable = Boolean(openAiApiKey);
	const integrationFlags = getIntegrationOperationFlags();
	const bullhornUsername = asTrimmedString(resolved?.bullhornUsername);
	const bullhornPassword = asTrimmedString(resolved?.bullhornPassword);
	const bullhornClientId = asTrimmedString(resolved?.bullhornClientId);
	const bullhornClientSecret = asTrimmedString(resolved?.bullhornClientSecret);
	return {
		careerSiteEnabled: toBooleanFlag(resolved?.careerSiteEnabled, false),
		clientPortalEnabled: toBooleanFlag(resolved?.clientPortalEnabled, true),
		careerHeroTitle: asTrimmedString(resolved?.careerHeroTitle) || DEFAULT_CAREER_HERO_TITLE,
		careerHeroBody: asTrimmedString(resolved?.careerHeroBody) || DEFAULT_CAREER_HERO_BODY,
		aiAvailable,
		apiErrorLogRetentionDays:
			Number.isInteger(resolved?.apiErrorLogRetentionDays) && resolved.apiErrorLogRetentionDays > 0
				? resolved.apiErrorLogRetentionDays
				: DEFAULT_API_ERROR_LOG_RETENTION_DAYS,
		googleMapsApiKey: maskConfiguredSecret(googleMapsApiKey),
		openAiApiKey: maskConfiguredSecret(openAiApiKey),
		hasGoogleMapsApiKey: Boolean(googleMapsApiKey),
		hasOpenAiApiKey: Boolean(openAiApiKey),
		smtpHost: asTrimmedString(resolved?.smtpHost),
		smtpPort: toNullablePort(resolved?.smtpPort),
		smtpSecure: Boolean(resolved?.smtpSecure),
		smtpUser: asTrimmedString(resolved?.smtpUser),
		smtpPass: maskConfiguredSecret(smtpPass),
		hasSmtpPass: Boolean(smtpPass),
		smtpFromName: asTrimmedString(resolved?.smtpFromName) || siteName,
		smtpFromEmail: asTrimmedString(resolved?.smtpFromEmail),
		bullhornUsername,
		bullhornPassword: maskConfiguredSecret(bullhornPassword),
		bullhornClientId,
		bullhornClientSecret: maskConfiguredSecret(bullhornClientSecret),
		bullhornCredentialsConfigured: Boolean(
			bullhornUsername
			&& bullhornPassword
			&& bullhornClientId
			&& bullhornClientSecret
		),
		objectStorageProvider: asTrimmedString(resolved?.objectStorageProvider) || 's3',
		objectStorageRegion: asTrimmedString(resolved?.objectStorageRegion) || 'us-east-1',
		objectStorageBucket: asTrimmedString(resolved?.objectStorageBucket),
		objectStorageEndpoint: asTrimmedString(resolved?.objectStorageEndpoint),
		objectStorageForcePathStyle:
			typeof resolved?.objectStorageForcePathStyle === 'boolean'
				? resolved.objectStorageForcePathStyle
				: true,
		objectStorageAccessKeyId: asTrimmedString(resolved?.objectStorageAccessKeyId),
		objectStorageSecretAccessKey: maskConfiguredSecret(objectStorageSecretAccessKey),
		hasObjectStorageSecretAccessKey: Boolean(objectStorageSecretAccessKey),
		emailTestMode: toBoolean(process.env.EMAIL_TEST_MODE, false),
		emailTestRecipient: asTrimmedString(process.env.EMAIL_TEST_RECIPIENT).toLowerCase(),
		openAiResumeModel: asTrimmedString(process.env.OPENAI_RESUME_MODEL) || DEFAULT_OPENAI_RESUME_MODEL,
		bullhornOperationsEnabled: integrationFlags.bullhornOperationsEnabled,
		zohoRecruitOperationsEnabled: integrationFlags.zohoRecruitOperationsEnabled
	};
}

function normalizeIntegrationSettings(setting) {
	const resolved = decryptSystemSettingRecord(setting);
	const siteName = asTrimmedString(resolved?.siteName) || DEFAULT_SITE_NAME;

	return {
		careerSiteEnabled: toBooleanFlag(resolved?.careerSiteEnabled, false),
		clientPortalEnabled: toBooleanFlag(resolved?.clientPortalEnabled, true),
		apiErrorLogRetentionDays:
			Number.isInteger(resolved?.apiErrorLogRetentionDays) && resolved.apiErrorLogRetentionDays > 0
				? resolved.apiErrorLogRetentionDays
				: DEFAULT_API_ERROR_LOG_RETENTION_DAYS,
		googleMapsApiKey: asTrimmedString(resolved?.googleMapsApiKey),
		openAiApiKey: asTrimmedString(resolved?.openAiApiKey),
		openAiResumeModel: asTrimmedString(process.env.OPENAI_RESUME_MODEL) || DEFAULT_OPENAI_RESUME_MODEL,
		smtpHost: asTrimmedString(resolved?.smtpHost),
		smtpPort: toNullablePort(resolved?.smtpPort),
		smtpSecure: Boolean(resolved?.smtpSecure),
		smtpUser: asTrimmedString(resolved?.smtpUser),
		smtpPass: asTrimmedString(resolved?.smtpPass),
		smtpFromName: asTrimmedString(resolved?.smtpFromName) || siteName,
		smtpFromEmail: asTrimmedString(resolved?.smtpFromEmail),
		bullhornUsername: asTrimmedString(resolved?.bullhornUsername),
		bullhornPassword: asTrimmedString(resolved?.bullhornPassword),
		bullhornClientId: asTrimmedString(resolved?.bullhornClientId),
		bullhornClientSecret: asTrimmedString(resolved?.bullhornClientSecret),
		objectStorageProvider: asTrimmedString(resolved?.objectStorageProvider) || 's3',
		objectStorageRegion: asTrimmedString(resolved?.objectStorageRegion) || 'us-east-1',
		objectStorageBucket: asTrimmedString(resolved?.objectStorageBucket),
		objectStorageEndpoint: asTrimmedString(resolved?.objectStorageEndpoint),
		objectStorageForcePathStyle:
			typeof resolved?.objectStorageForcePathStyle === 'boolean'
				? resolved.objectStorageForcePathStyle
				: true,
		objectStorageAccessKeyId: asTrimmedString(resolved?.objectStorageAccessKeyId),
		objectStorageSecretAccessKey: asTrimmedString(resolved?.objectStorageSecretAccessKey),
		emailTestMode: toBoolean(process.env.EMAIL_TEST_MODE, false),
		emailTestRecipient: asTrimmedString(process.env.EMAIL_TEST_RECIPIENT).toLowerCase()
	};
}

function shouldSkipSystemSettingsDbRead() {
	if (process.env.SKIP_SYSTEM_SETTINGS_DB_DURING_BUILD === 'false') {
		return false;
	}

	return process.env.NEXT_PHASE === NEXT_PHASE_PRODUCTION_BUILD;
}

export async function getRawSystemSettingRecord() {
	if (shouldSkipSystemSettingsDbRead()) {
		return null;
	}

	try {
		return await prisma.systemSetting.findFirst({
			orderBy: {
				id: 'asc'
			}
		});
	} catch {
		return null;
	}
}

export async function getSystemSettingRecord() {
	const raw = await getRawSystemSettingRecord();
	return decryptSystemSettingRecord(raw);
}

export async function getSystemBranding() {
	const setting = await getSystemSettingRecord();
	return serializeSystemBranding(setting);
}

export function clearSystemSettingsCache() {
	integrationSettingsCache = null;
	integrationSettingsCacheAt = 0;
	integrationSettingsPromise = null;
}

export async function getIntegrationSettings({ forceRefresh = false } = {}) {
	const now = Date.now();
	if (!forceRefresh && integrationSettingsCache && now - integrationSettingsCacheAt < INTEGRATION_SETTINGS_CACHE_TTL_MS) {
		return integrationSettingsCache;
	}

	if (!forceRefresh && integrationSettingsPromise) {
		return integrationSettingsPromise;
	}

	integrationSettingsPromise = (async () => {
		const setting = await getSystemSettingRecord();
		const normalized = normalizeIntegrationSettings(setting);
		integrationSettingsCache = normalized;
		integrationSettingsCacheAt = Date.now();
		return normalized;
	})().finally(() => {
		integrationSettingsPromise = null;
	});

	return integrationSettingsPromise;
}
