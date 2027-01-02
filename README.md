# @d3linma/homebridge-verisure

This is a modified version of [homebridge-verisure](https://github.com/ptz0n/homebridge-verisure)
by Erik Eng, used under the [MIT license](LICENSE). See the [changelog](CHANGELOG.md)
for what differs. It has its own package name so that updates to the original don't
replace it.

This is an unofficial plugin. It is not affiliated with, or endorsed by, Verisure, the
Homebridge project or the author of the original plugin.

This is a plugin for [Homebridge](https://homebridge.io). It's
an implementation for your Verisure installation and exposes the following devices:

- Security alarm
- Climate sensor
- Magnetic contact
- Night Control
- Siren
- SmartLock
- SmartPlug
- Smoke detector
- Vibration detector

## Requirements

* Node.js 22 or later
* Homebridge 2.0 or later

## Protect linked devices & accounts

If configured, this plugin will expose your security system and door lock.
Please protect you installation from unauthorised access:

1. Generate a unique `pin` for your config. Never, ever use the default one.
2. Lock all devices with access to your installation when not in use.
3. Remove access from users that no longer need it.
4. Keep your devices up to date.

## Installation

This version is not published to npm. Build a package from this repository and install it:

```bash
npm install
npm run build
npm pack
npm install -g ./d3linma-homebridge-verisure-*.tgz
```

If the original `homebridge-verisure` is installed, remove it with
`npm uninstall -g homebridge-verisure` before you restart Homebridge. Don't use the
Homebridge UI for that, since it can also remove the plugin's config. Both use the platform name `verisure`, and Homebridge can only hand
existing accessories over to this plugin when it's the only one with that name.

Now you can update your configuration file to enable the plugin, see sample
snippet below.

## Configuration

As part of your configuration, add an object with your Verisure credentials to
your array (list) of enabled platform plugins. Example config:

```json
"platforms": [
  {
    "platform" : "verisure",
    "name" : "Verisure",
    "email": "your@email.com",
    "password": "yourT0p5ecre7Passw0rd",
    "cookies": [
      "vid=myTopSecretToken",
      "vs-access=myAccessToken",
      "vs-refresh=myRefreshToken"
    ],
    "alarmCode": "0000",
    "doorCode": "000000",
    "installations": ["Alias"],
    "pollInterval": 60
  }
]
```

* __`email`__ Required string containing your Verisure account email address.
* __`password`__ Required string containing your Verisure account password. Not needed if you use `cookies`.
* __`cookies`__ Required array of strings for accounts with MFA enabled.
* `alarmCode` Optional string containing your security system alarm code.
* `doorCode` Optional string containing your door lock code.
* `installations` Optional array for filtering installations based on Verisure alias. Defaults to `[]`
* `pollInterval` Optional integer containing poll interval in seconds. Defaults to `60`.
* `accountPermission` Optional string, `full` or `limited`. Set to `limited` if the Verisure account isn't allowed to manage door lock settings. Locks still work, but the auto-lock and audio switches are removed. Defaults to `full`.
* `showAutoLockSwitch` Optional boolean for exposing door lock auto lock switch. Defaults to `true`.
* `showAudioSwitch` Optional boolean for exposing door audio volume switch. Defaults to `true`.
* `audioOffValue` Optional string for door audio volume, `SILENCE` or `LOW`. Defaults to `SILENCE`.
* `audioOnValue` Optional string for door audio volume, `LOW` or `HIGH`. Defaults to `LOW`.
* `forceArm` Optional boolean. Bypasses Verisure's "a door/window is open" guard when arming. Defaults to `true` - without it, arming can silently fail depending on sensor state.
* `excludedAccessoryTypes` Optional array to hide entire accessory types: `alarm`, `climateSensor`, `contactSensor`, `doorLock`, `smartPlug`.
* `excludedDevices` Optional array of device labels or area names (e.g. `"Kitchen"`) to hide regardless of type.
* `maxStaleMinutes` Optional integer. How many minutes HomeKit may be shown the last known state when Verisure can't be reached, before accessories are shown as not responding. Defaults to `10`.

### Rate limits

Verisure limits how many API calls an account can make per day; exceeding it
gets your account temporarily blocked. This plugin makes one request per
installation per `pollInterval` tick, shared by every accessory on it, plus a
short-lived cache that collapses bursts of near-simultaneous HomeKit reads.
HomeKit is answered with the last known state right away, while a fresh one is
fetched in the background.
If Verisure does rate-limit the account anyway, polling for that installation
pauses automatically for 15 minutes.

### Multi-factor authentication

> [Verisure] MFA is enabled for user. Please see README.

In 2021 Verisure started enrolling MFA which requires you to obtain cookies. These cookies are used instead of a `password` in your config and will need to be renewed yearly. After installing the plugin, run `npx homebridge-verisure` in your terminal and copy the output values into your config.

```bash
$ npx homebridge-verisure@latest
✔ What is your login email? · foo@bar.com
✔ What is your password? · ********************

 One-time code sent.

✔ What is your one-time code? · FAKE12

 Your config is ready.

{
  "platform": "verisure",
  "name": "Verisure",
  "email": "foo@bar.com",
  "cookies": [
    "vid=myTopSecretToken",
    "vs-access=myAccessToken",
    "vs-refresh=myRefreshToken"
  ]
}
```

### Environment variables

For convenience, the following environment variables can be used instead of placing secrets in your `config.json`.

* `VERISURE_ALARM_CODE`
* `VERISURE_COOKIES` - Join into a string, separated by `;`. Example: `vid=myTopSecretToken;vs-access=myAccessToken;vs-refresh=myRefreshToken`.
* `VERISURE_DOOR_CODE`
* `VERISURE_EMAIL`
* `VERISURE_PASSWORD`

## Known limitations

* Verisure's alarm system has no equivalent of HomeKit's "Night" state; a client that lets you pick it anyway (e.g. Eve) will have the request rejected.
* Climate sensor readings update roughly every 6 hours on Verisure's side; HomeKit will show that same stale-looking value in between.

## Development

```bash
npm install
npm run build   # compile TypeScript to dist/
npm test        # lint, build, and run the test suite
npm start       # build and launch a local Homebridge instance for manual testing
```
