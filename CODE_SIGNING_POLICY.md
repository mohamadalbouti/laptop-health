# Code signing policy

Free code signing for SpecFit's direct-download installer is provided by
[SignPath.io](https://about.signpath.io), with a certificate by the
[SignPath Foundation](https://signpath.org).

> **Status:** the application to SignPath Foundation is pending. Until it is
> accepted, no signed installer exists, and none is published.

## What is signed

Only release builds made by this repository's
[release workflow](.github/workflows/release.yml) on GitHub-hosted runners,
from the `main` branch:

- `laptop-health.exe`, the app
- `lh-elevated.exe`, the one-time admin helper
- `SpecFit_<version>_x64-setup.exe`, the installer

Nothing built on a personal machine is signed. The Microsoft Store version is
signed by Microsoft, not by this certificate.

## Team

| Role | Member |
|---|---|
| Committer and reviewer | [mohamadalbouti](https://github.com/mohamadalbouti) (Mohamad Samer Albouti) |
| Approver (each signing request) | [mohamadalbouti](https://github.com/mohamadalbouti) (Mohamad Samer Albouti) |

All changes reach `main` through a pull request with the required CI check.
Members use multi-factor authentication for GitHub and SignPath.

## Privacy

SpecFit does not connect to the internet. It does not send any information to
any system, including the author's, unless the user asks it to; it has no
feature that does. See the [privacy policy](https://zinadsec.com/specfit/privacy/).

The installer downloads nothing. It requires the Microsoft Edge WebView2
runtime, which Windows 11 and an updated Windows 10 already have.

## Reporting

Report a security issue, or a signed file you believe was not built from this
repository, privately: see [SECURITY.md](SECURITY.md).
