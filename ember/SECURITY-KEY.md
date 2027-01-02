# Mac USB security key

The optional helper handles one WebAuthn request from the focused local HTTPS tab.
It uses Yubico's client with a single connected YubiKey. The outer T3 window gets
the origin from Electron, asks the user to choose the key, and handles PIN entry
outside the site. An encrypted, authenticated, one-use channel to a short-lived
loopback process carries the operation. Closing, cancelling or navigating the tab
invalidates the current request. The key must still confirm user presence.

## Set up on Apple silicon

Use a reviewed copy of this branch and the Mac's Python 3.9. From the repository root,
for a first installation only, run these as the signed-in user.

```sh
umask 077
dir="$HOME/.agents/security-key"
mkdir -m 700 "$dir" &&
  /usr/bin/python3 -I -B -m venv "$dir/venv" &&
  "$dir/venv/bin/python3" -I -B -m pip install --no-cache-dir --no-compile --only-binary=:all: --require-hashes -r ember/security-key-requirements.txt &&
  /usr/bin/install -m 700 ember/security_key.py "$dir/security_key.py" &&
  "$dir/security_key.py" --info
```

The info command only checks for a connected key, whether a PIN is configured,
the retry count and a lock or PIN-change requirement. A site's verification
policy determines whether a particular request needs a PIN.

## Verify after loading the matching interface

1. In a local desktop tab, open https://webauthn.io. Use a fresh test name.
   Under Advanced Settings, select required user verification and cross-platform
   attachment if offered. Leave attestation at none.
2. Select Register, verify that T3 shows https://webauthn.io and choose Use YubiKey.
   Cancel the PIN prompt once. Check that focus returns to the same tab.
3. Register again. Only the user enters the PIN and touches the key. A successful
   registration creates a demo credential on the key. Then choose Authenticate
   with the same name, enter the PIN if asked and touch the key. Never deliberately
   submit a wrong PIN to test. Check that the site itself verifies the response.

Conditional requests, platform-only credentials, unsupported extensions and
direct attestation stay with the browser. Use browser keeps the site's normal
sign-in flow. Multiple discoverable accounts require choosing a username on the site.
A remote headless tab has no access to this Mac's key.

## What has to be tested with a person

A public WebAuthn.io request can reach the PIN or touch stage without the user,
and tests can exercise the complete dialog with a stand-in device. Neither
proves that a site accepted a signature. Only the owner can verify an actual
registration and sign-in after the matching interface loads. Keep a working
Cloudflare session open throughout this check.

## Remove

After cancelling any outstanding operation, remove the dedicated helper and
its private venv under `~/.agents/security-key/`. No service or login item is
installed. Without the helper, new tabs use the browser's usual WebAuthn path.
To remove the interface feature too, revert its commits in the custom repository.
Removing the helper does not delete any registered credentials.
