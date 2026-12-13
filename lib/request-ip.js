function isTrustedProxyEnabled() {
	return String(process.env.TRUST_PROXY || '').trim().toLowerCase() === 'true';
}

function normalizeIpCandidate(rawValue) {
	if (!rawValue) return '';
	let candidate = String(rawValue).trim();
	if (!candidate) return '';
	// Strip IPv6 brackets and optional port (e.g., [2001:db8::1]:1234 or 1.2.3.4:1234)
	if (candidate.startsWith('[')) {
		const closingIdx = candidate.indexOf(']');
		if (closingIdx !== -1) {
			candidate = candidate.slice(1, closingIdx);
		}
	} else if ((candidate.match(/:/g) || []).length === 1 && candidate.includes('.')) {
		candidate = candidate.split(':')[0];
	}
	if (candidate.toLowerCase().startsWith('::ffff:')) {
		candidate = candidate.slice(7);
	}
	if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(candidate)) {
		const octets = candidate.split('.').map(Number);
		if (octets.every((octet) => octet >= 0 && octet <= 255)) {
			return candidate;
		}
		return '';
	}
	if (/^[0-9a-fA-F:]{2,45}$/.test(candidate) && candidate.includes(':')) {
		return candidate.toLowerCase();
	}
	return '';
}

function extractForwardedIp(req) {
	const xff = String(req?.headers?.get('x-forwarded-for') || '');
	if (xff) {
		const parts = xff.split(',').map((entry) => normalizeIpCandidate(entry)).filter(Boolean);
		if (parts.length > 0) {
			return parts[0];
		}
	}
	const realIp = normalizeIpCandidate(req?.headers?.get('x-real-ip'));
	if (realIp) {
		return realIp;
	}
	const cfIp = normalizeIpCandidate(req?.headers?.get('cf-connecting-ip'));
	if (cfIp) {
		return cfIp;
	}
	return '';
}

/**
 * Resolves the client IP safely.
 * Forwarding headers (`X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP`) are only
 * read when `TRUST_PROXY=true` (when the edge proxy overwrites incoming client headers).
 */
export function resolveClientIp(req) {
	if (isTrustedProxyEnabled()) {
		const proxiedIp = extractForwardedIp(req);
		if (proxiedIp) {
			return proxiedIp;
		}
	}

	const directIp = normalizeIpCandidate(req?.ip || req?.socket?.remoteAddress);
	if (directIp) {
		return directIp;
	}

	return 'direct';
}
