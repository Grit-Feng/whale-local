# SkillHub provider boundary

The bundled vendor/skillhub_1_2_1.py is the audited Data Agent SkillHub CLI 1.2.1, downloaded from https://data-agent.lzzg365.com/skillhub/skillhub.py.
SHA-256: c442aeb938e6c77a7ad1156c688a2ef98b260861cdeeeee22a694eb7cab6e610.
The wrapper verifies that digest before import. Updating the official CLI requires reviewing the new code and updating this pin; silent CLI self-update is disabled.

The desktop service uses the project's embedded Python with shell=false. It passes an operation as JSON over stdin. The wrapper invokes the official install/list/sync/run commands with overridden configuration and package roots under data/skills. No global CLI installation, PATH modification, HOME override, or other AI client's skills directory is involved. Credentials are DPAPI CurrentUser encrypted .key files; they are not command-line arguments or registry JSON fields. This runtime currently supports Windows.

Only the registered qn-qw-account-forbidden adapter is executable. Its public function schema and validation are in manifest.js. SkillHub instructions are parsed for a single supported install identifier; pasted commands never run. Local packages must be a folder containing regular SKILL.md and manifest.json files, with manifest fields id, adapter=skillhub, provider=skillhub, baseUrl=https://data-agent.lzzg365.com. Unsupported IDs/providers are explicitly rejected. Local source files are never deleted. The registered SkillHub adapter still syncs the official package before querying.

Network destinations are fixed HTTPS and redirects are rejected. Package extraction is staged, bounded, and rejects unsafe paths, links, duplicate/case-colliding names, encrypted archives and excessive compression. Query data is not stored in the registry or run log. Run summaries retain at most 500 entries. Disabling cancels active operations; removing first disables the entry and only removes registration after private credentials and managed package cleanup succeeds. A failed cleanup leaves a disabled entry for a retry after refreshing its revision.

Tests can inject adapter.call(action, payload, signal) into SkillService and use isolated temporary roots. No mock fallback is active in production.

The 1.2.1 review found only UTF-16/BOM parameter-file support and optional --output file writing in addition to the version change. The wrapper exposes neither option: parameters still use JSON stdin and results use compact stdout. Network/install/sync/update-exit behavior is unchanged. The old vendor/skillhub.py remains for in-flight/rollback compatibility; deploy the new versioned vendor first, then atomically replace the wrapper.

Controlled error codes distinguish cli_version_outdated, authentication_failed (401), permission_denied (403), rate_limited (429), upstream_http_error, network_unavailable (including 502/503/504), and upstream_business_error. The wrapper never forwards raw CLI stderr or upstream error bodies; missing parameters return a fixed clarification. skill_updated still requires rereading the package before retrying.
