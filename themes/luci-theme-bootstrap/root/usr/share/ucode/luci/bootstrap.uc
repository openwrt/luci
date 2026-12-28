const tv_agents = /HbbTV\/|Smart[ -]?TV|Android TV|GoogleTV|AppleTV|(^|[^a-z])Kodi([^a-z]|$)/i;

function tv_active(http, config) {
	const mode = config?.main?.tvmode;

	if (mode == 'on')
		return true;

	if (mode == 'off')
		return false;

	return match(http.getenv('HTTP_USER_AGENT') ?? '', tv_agents) != null;
}

return { tv_active };
