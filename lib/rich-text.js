export function stripRichTextToPlainText(value) {
	const html = String(value ?? '')
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'")
		.replace(/\s+/g, ' ')
		.trim();

	return html;
}

export function hasMeaningfulRichTextContent(value) {
	return stripRichTextToPlainText(value).length > 0;
}

const DANGEROUS_PAIRED_TAGS =
	/<(script|style|iframe|frame|frameset|object|embed|applet|svg|math|form|textarea|select|button)\b[^>]*>[\s\S]*?<\/\1>/gi;
const DANGEROUS_UNPAIRED_TAGS =
	/<\/?(script|style|iframe|frame|frameset|object|embed|applet|svg|math|form|input|textarea|select|button|meta|link|base)\b[^>]*\/?>/gi;
const EVENT_HANDLER_ATTRS = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const SRCDOC_ATTR = /\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const DANGEROUS_URI_ATTRS =
	/\s+(href|src|xlink:href|action|formaction)\s*=\s*(?:"\s*(?:javascript:|vbscript:|data:text\/html)[^"]*"|'\s*(?:javascript:|vbscript:|data:text\/html)[^']*'|[^\s>]*?(?:javascript:|vbscript:|data:text\/html)[^\s>]*)/gi;

export function sanitizeRichTextHtml(value) {
	const html = String(value ?? '')
		.replace(DANGEROUS_PAIRED_TAGS, '')
		.replace(DANGEROUS_UNPAIRED_TAGS, '')
		.replace(EVENT_HANDLER_ATTRS, '')
		.replace(SRCDOC_ATTR, '')
		.replace(DANGEROUS_URI_ATTRS, '')
		.trim();

	if (!hasMeaningfulRichTextContent(html)) {
		return null;
	}

	return html;
}
