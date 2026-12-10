'use client';

export default function JobQoreLogo({
	siteName = 'JobQore',
	logoUrl = '/branding/jobqore-logo.svg',
	hasCustomLogo = false,
	variant = 'light',
	className = '',
	showTagline = true
}) {
	if (hasCustomLogo && logoUrl) {
		return <img src={logoUrl} alt={siteName} className={className} />;
	}

	const isDarkSurface = variant === 'dark';
	const textColor = isDarkSurface ? '#F8FAFC' : '#111827';
	const subColor = isDarkSurface ? '#94A3B8' : '#64748B';
	const qColor = isDarkSurface ? '#22D3EE' : '#6366F1';
	const badgeBg = isDarkSurface ? '#1E293B' : '#111827';
	const badgeStroke = isDarkSurface ? '#334155' : 'none';
	const displayName = String(siteName || '').trim() || 'JobQore';
	const isDefaultBrand = displayName.toLowerCase() === 'jobqore';

	return (
		<span className={`jq-brand-lockup ${isDarkSurface ? 'is-dark' : 'is-light'} ${className}`.trim()}>
			<svg
				className="jq-brand-mark"
				viewBox="0 0 64 64"
				fill="none"
				aria-hidden="true"
			>
				<rect
					x="2"
					y="2"
					width="60"
					height="60"
					rx="16"
					fill={badgeBg}
					stroke={badgeStroke}
					strokeWidth={isDarkSurface ? '2' : '0'}
				/>
				<path
					d="M46.5 28.5C46.5 38.4411 38.4411 46.5 28.5 46.5C18.5589 46.5 10.5 38.4411 10.5 28.5C10.5 18.5589 18.5589 10.5 28.5 10.5C36.68 10.5 43.58 15.96 45.78 23.45"
					stroke={isDarkSurface ? '#818CF8' : '#6366F1'}
					strokeWidth="6.5"
					strokeLinecap="round"
				/>
				<circle cx="28.5" cy="24.5" r="4.5" fill={isDarkSurface ? '#22D3EE' : '#06B6D4'} />
				<path
					d="M21.5 36.2C22.7 32.8 25.3 31 28.5 31C31.7 31 34.3 32.8 35.5 36.2"
					stroke="#F8FAFC"
					strokeWidth="3.2"
					strokeLinecap="round"
				/>
				<path d="M36 36L51 51" stroke={badgeBg} strokeWidth="10" strokeLinecap="round" />
				<path
					d="M35.5 35.5L50.5 50.5"
					stroke={isDarkSurface ? '#22D3EE' : '#06B6D4'}
					strokeWidth="6.5"
					strokeLinecap="round"
				/>
				<circle cx="48.5" cy="18.5" r="3" fill={isDarkSurface ? '#22D3EE' : '#06B6D4'} />
			</svg>
			<span className="jq-brand-text">
				<span className="jq-brand-wordmark" style={{ color: textColor }}>
					{isDefaultBrand ? (
						<>
							Job<span style={{ color: qColor }}>Q</span>ore
						</>
					) : (
						displayName
					)}
				</span>
				{showTagline ? (
					<span className="jq-brand-tagline" style={{ color: subColor }}>
						Find Talent. Build Teams.
					</span>
				) : null}
			</span>
		</span>
	);
}
