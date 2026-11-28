# Homebrew 6 requires explicit trust before loading third-party tap formulae.
# Personal taps (not in dmmulroy's upstream): plannotator and poteto/noodle.
__define_component brew_trust darwin optional "Trusted Homebrew taps"

component_brew_trust_install() {
    if ! brew help trust >/dev/null 2>&1; then
        __print_info "This Homebrew has no 'brew trust'; nothing to trust"
        return 0
    fi
    brew tap plannotator/tap >/dev/null || return 1
    brew trust plannotator/tap >/dev/null || return 1
    brew tap poteto/tap >/dev/null || return 1
    brew trust --formula poteto/tap/noodle >/dev/null || return 1
    __print_success "Trusted plannotator/tap and poteto/tap/noodle"
}

component_brew_trust_update() {
    component_brew_trust_install
}

component_brew_trust_check() {
    __doctor_check --warn --hint "run: ${SCRIPT_NAME} init --only brew_trust" "poteto/tap is tapped" __brew_has_tap poteto/tap
}

__brew_has_tap() {
    brew tap | grep -qx "$1"
}
