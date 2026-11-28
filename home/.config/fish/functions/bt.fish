# Load the Braintrust API key from macOS Keychain only for the CLI process.
function bt --description 'Braintrust CLI with macOS Keychain authentication'
    if set -q BRAINTRUST_API_KEY; and test -n "$BRAINTRUST_API_KEY"
        command bt $argv
        return $status
    end

    # Help and version do not need credentials or a Keychain prompt.
    if contains -- --help $argv; or contains -- -h $argv; or contains -- --version $argv; or contains -- -V $argv
        command bt $argv
        return $status
    end

    set -l braintrust_key (command /usr/bin/security find-generic-password -a "$USER" -s 'dev.braintrust.bt.api-key' -w)
    if test $status -ne 0; or test -z "$braintrust_key"
        printf '%s\n' 'Braintrust Keychain lookup failed. Run braintrust-key-setup to save your API key.' >&2
        return 1
    end

    set -lx BRAINTRUST_API_KEY "$braintrust_key"
    command bt $argv
end
