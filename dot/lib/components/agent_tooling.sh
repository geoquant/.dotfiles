# Personal agent tooling (not in dmmulroy's upstream): Pi's visual settings,
# ~/.local/bin/agent-tooling sync (the local skill and package stack), and
# skill-visibility apply (~/.agents/skill-visibility.conf).
__define_component agent_tooling all optional "Agent tooling (Pi settings, skills, packages)"

AGENT_TOOLING_BIN="${HOME_DIR}/.local/bin/agent-tooling"

component_agent_tooling_install() {
    if ! __command_exists pi; then
        __print_warning "pi not installed; skipping agent tooling"
        return 0
    fi
    __ensure_pi_visual_settings || return 1
    "$AGENT_TOOLING_BIN" sync || return 1
    # After `pi update` (pi component) resets git packages: reapply which skills agents see.
    "${HOME_DIR}/.local/bin/skill-visibility" apply
}

component_agent_tooling_update() {
    component_agent_tooling_install
}

component_agent_tooling_check() {
    __doctor_check --warn --hint "run: ${SCRIPT_NAME} init --only agent_tooling" "agent-tooling is executable" test -x "$AGENT_TOOLING_BIN"
}

# Keep Pi's visual tooling settings machine-local while making them reproducible
# through dot init/update. Pi renders Mermaid as Unicode terminal art and
# /skill:<name> commands stay enabled. The live settings file stays untracked
# because it also holds per-machine provider and package preferences.
__ensure_pi_visual_settings() {
    local settings_file="${HOME}/.pi/agent/settings.json"

    if ! __command_exists node; then
        __print_warning "Node.js not found; skipping Pi Mermaid configuration"
        return 0
    fi

    if node - "${settings_file}" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");

const settingsPath = process.argv[2];
let settings = {};
let mode = 0o600;

try {
  settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  mode = fs.statSync(settingsPath).mode & 0o777;
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}

if (settings === null || typeof settings !== "object" || Array.isArray(settings)) {
  throw new Error(`Pi settings must be a JSON object: ${settingsPath}`);
}
if (settings.markdown !== undefined &&
    (settings.markdown === null || typeof settings.markdown !== "object" || Array.isArray(settings.markdown))) {
  throw new Error(`Pi markdown settings must be a JSON object: ${settingsPath}`);
}

settings.markdown ??= {};
const changed = settings.markdown.mermaid !== "streaming" || settings.enableSkillCommands !== true;
if (!changed) process.exit(0);
settings.markdown.mermaid = "streaming";
settings.enableSkillCommands = true;

fs.mkdirSync(path.dirname(settingsPath), { recursive: true, mode: 0o700 });
const temporaryPath = `${settingsPath}.${process.pid}.tmp`;
fs.writeFileSync(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, { mode });
fs.chmodSync(temporaryPath, mode);
fs.renameSync(temporaryPath, settingsPath);
NODE
    then
        __print_success "Pi visual tooling enabled (Mermaid rendering and skill commands)"
    else
        __print_error "Failed to configure Pi Mermaid rendering"
        return 1
    fi
}
