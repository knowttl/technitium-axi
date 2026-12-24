# Changelog

## [0.2.3](https://github.com/knowttl/technitium-axi/compare/technitium-axi-v0.2.2...technitium-axi-v0.2.3) (2026-12-24)


### Bug Fixes

* print no new vendor text for refused writes in hosted runs ([#117](https://github.com/knowttl/technitium-axi/issues/117)) ([e7086a7](https://github.com/knowttl/technitium-axi/commit/e7086a7d21cd2c43eb5ee756c2a4a58a8f859bf7))

## [0.2.2](https://github.com/knowttl/technitium-axi/compare/technitium-axi-v0.2.1...technitium-axi-v0.2.2) (2026-12-24)


### Bug Fixes

* hide credentials before cutting text, and in every base64 form ([#116](https://github.com/knowttl/technitium-axi/issues/116)) ([39c1306](https://github.com/knowttl/technitium-axi/commit/39c13061d177bce40e725c311f889e0fd9cb313c))
* redact selected secrets with percent escapes in any case ([#114](https://github.com/knowttl/technitium-axi/issues/114)) ([b34b2f7](https://github.com/knowttl/technitium-axi/commit/b34b2f731e5d6ca5380483370b47b7725f6aeeb9))

## [0.2.1](https://github.com/knowttl/technitium-axi/compare/technitium-axi-v0.2.0...technitium-axi-v0.2.1) (2026-12-24)


### Bug Fixes

* check the packaged version against package.json so releases can publish ([#112](https://github.com/knowttl/technitium-axi/issues/112)) ([22f9f5f](https://github.com/knowttl/technitium-axi/commit/22f9f5f1dc8b22e29d2b05b2f9911f73dcb1b3e8))

## [0.2.0](https://github.com/knowttl/technitium-axi/compare/technitium-axi-v0.1.1...technitium-axi-v0.2.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* A profile without a write setting, including an environment profile, can now execute writes after the usual preview and confirmation, and the server's permissions for the token decide what succeeds. To keep the former read-only default, set "writes": { "allowWrites": false } in the profile or TECHNITIUM_AXI_READ_ONLY=true.

### Features

* allow reads and writes by default and add one switch for vendor secrets ([#111](https://github.com/knowttl/technitium-axi/issues/111)) ([2935925](https://github.com/knowttl/technitium-axi/commit/29359258c678e5c6f922bed256898fac578c4a5e))


### Bug Fixes

* advertise only applicable read controls ([#85](https://github.com/knowttl/technitium-axi/issues/85)) ([047dd4b](https://github.com/knowttl/technitium-axi/commit/047dd4bc2c99dc75077be906c39524fdecc023b3))
* let Technitium decide SSO and cluster write permissions ([#110](https://github.com/knowttl/technitium-axi/issues/110)) ([dab8604](https://github.com/knowttl/technitium-axi/commit/dab860459a1a714efb68b24b39bf89c0c99b3304))
* match explicit login usernames case-insensitively ([#88](https://github.com/knowttl/technitium-axi/issues/88)) ([507ef93](https://github.com/knowttl/technitium-axi/commit/507ef93469167b8e0d8d7f40f3263f60a1084738))
* match only staging-file creates in the credential journey open hook, correct README release claim ([#98](https://github.com/knowttl/technitium-axi/issues/98)) ([eced37f](https://github.com/knowttl/technitium-axi/commit/eced37f665d33edf4e6cc02209dc944a557eab44))
* normalize cluster lifecycle postconditions ([#86](https://github.com/knowttl/technitium-axi/issues/86)) ([bd358a5](https://github.com/knowttl/technitium-axi/commit/bd358a5eb7b69d1657fdbf5a6ccbaa617cf5d668))
* preserve IPv6 scopes in zone option normalization ([#89](https://github.com/knowttl/technitium-axi/issues/89)) ([7189f08](https://github.com/knowttl/technitium-axi/commit/7189f089f83393ec36363d389d50506ec7bdbf17))
* read only apex records for resync verification ([#83](https://github.com/knowttl/technitium-axi/issues/83)) ([66ddecc](https://github.com/knowttl/technitium-axi/commit/66ddecc78df4947abffdf61f67f060649fbd9630))
* reconcile named leave, promote and primary delete through a trusted replacement profile ([#107](https://github.com/knowttl/technitium-axi/issues/107)) ([05dabbc](https://github.com/knowttl/technitium-axi/commit/05dabbc9857cf665946960935b8d64f14fc92374))
* replace the generated npm wrapper with two links ([#105](https://github.com/knowttl/technitium-axi/issues/105)) ([6c2124a](https://github.com/knowttl/technitium-axi/commit/6c2124ae1244a3b0ef561c5494ac3d98e474705e))
* resolve npm from the caller PATH when it is not beside node ([#102](https://github.com/knowttl/technitium-axi/issues/102)) ([0457313](https://github.com/knowttl/technitium-axi/commit/045731304188433c4b437756ef8b98361baedf06))
* retired-gate guard catches dotted names, all markdown extensions and only real changelogs ([#100](https://github.com/knowttl/technitium-axi/issues/100)) ([a55acdb](https://github.com/knowttl/technitium-axi/commit/a55acdbceb3878e243df1c546e54829f13d3c2cd))
* serialize credential store updates ([#91](https://github.com/knowttl/technitium-axi/issues/91)) ([6bf495b](https://github.com/knowttl/technitium-axi/commit/6bf495be17c646a7ffabbf374237abd4067de380))
* stop PATH-forwarding npm shims from looping through the toolchain npm wrapper ([#103](https://github.com/knowttl/technitium-axi/issues/103)) ([8b73197](https://github.com/knowttl/technitium-axi/commit/8b731971bea8b76a66fd930379a39acb3be34db7))
* validate DHCP scope changes before dispatch ([#93](https://github.com/knowttl/technitium-axi/issues/93)) ([321af15](https://github.com/knowttl/technitium-axi/commit/321af15bc7e59b4b0c53a8504313da39ed961724))


### Performance Improvements

* make generated credential validator zero-Ajv and stale-checked ([#82](https://github.com/knowttl/technitium-axi/issues/82)) ([8c32ed7](https://github.com/knowttl/technitium-axi/commit/8c32ed75784973e625f639ebdeb95bf4fb2519a6))
* reuse packed CLI archives across offline journeys ([#75](https://github.com/knowttl/technitium-axi/issues/75)) ([932d1ab](https://github.com/knowttl/technitium-axi/commit/932d1ab4f6e0e18c1dc74264b990c5e52dc0c118))
* run offline journeys concurrently and make check:generated self-contained ([#77](https://github.com/knowttl/technitium-axi/issues/77)) ([ca6bbff](https://github.com/knowttl/technitium-axi/commit/ca6bbff7131123e7d1ea00a5b7b8521df6116ca9))
* speed up test suite without shared Node compile cache ([#81](https://github.com/knowttl/technitium-axi/issues/81)) ([402653c](https://github.com/knowttl/technitium-axi/commit/402653cd4626056b75bd9dce5a349872d9696adb))

## [0.1.1](https://github.com/knowttl/technitium-axi/compare/technitium-axi-v0.1.0...technitium-axi-v0.1.1) (2026-11-03)


### Features

* add account management and authorized SSO user writes ([#58](https://github.com/knowttl/technitium-axi/issues/58)) ([f7dcc01](https://github.com/knowttl/technitium-axi/commit/f7dcc0198ea378615ca444d99a5555b9fe1d81de))
* add admin account and permission management commands ([#60](https://github.com/knowttl/technitium-axi/issues/60)) ([dfe172a](https://github.com/knowttl/technitium-axi/commit/dfe172abc15f75a78ed6490d938cae68f04adc1e))
* add app download, uninstall, and configuration writes ([#47](https://github.com/knowttl/technitium-axi/issues/47)) ([f40b0de](https://github.com/knowttl/technitium-axi/commit/f40b0de70439acb2ee24cef69058bca208060d5b))
* add cluster lifecycle commands and topology verification ([#64](https://github.com/knowttl/technitium-axi/issues/64)) ([dec73eb](https://github.com/knowttl/technitium-axi/commit/dec73eb48b99e4fd4e49a6c49b0416754c2d7be7))
* add DHCP lease and scope write commands ([#48](https://github.com/knowttl/technitium-axi/issues/48)) ([0d45c70](https://github.com/knowttl/technitium-axi/commit/0d45c7039caf48b451f5ad593f728479fe4e3407))
* add DNSSEC lifecycle write commands ([#25](https://github.com/knowttl/technitium-axi/issues/25)) ([eb38469](https://github.com/knowttl/technitium-axi/commit/eb38469c11b958be0b2805153ed8ac133e73946e))
* add explicitly granted writes with preview confirmation and journaling ([#23](https://github.com/knowttl/technitium-axi/issues/23)) ([39614cb](https://github.com/knowttl/technitium-axi/commit/39614cb105e7e59f184acd48b5aae063d44f2f6e))
* add list and cache mutations and expose DNS resolve results ([#30](https://github.com/knowttl/technitium-axi/issues/30)) ([15511ff](https://github.com/knowttl/technitium-axi/commit/15511ffa60d4e17109d0d6167e753c3027322249))
* add SSO and LDAP configuration commands ([#66](https://github.com/knowttl/technitium-axi/issues/66)) ([c8d45e7](https://github.com/knowttl/technitium-axi/commit/c8d45e77afed8d8c3c0a5ebf059d2391bf1f5d63))
* audit operation parameter and capability closure ([#67](https://github.com/knowttl/technitium-axi/issues/67)) ([b4b2613](https://github.com/knowttl/technitium-axi/commit/b4b2613a27053be53e8f13134a6a746934579511))
* expand settings writes and add protected uploads and log actions ([#43](https://github.com/knowttl/technitium-axi/issues/43)) ([480f53f](https://github.com/knowttl/technitium-axi/commit/480f53f0427b71842ee6a1915a4cc9fe195c0d98))
* expand zone lifecycle and permission commands ([#41](https://github.com/knowttl/technitium-axi/issues/41)) ([1d3dfb0](https://github.com/knowttl/technitium-axi/commit/1d3dfb035c64f118c0c5cc3a4500b4ff37e60aac))


### Bug Fixes

* correct Technitium response handling and enable DNAME deletion ([#68](https://github.com/knowttl/technitium-axi/issues/68)) ([4620f36](https://github.com/knowttl/technitium-axi/commit/4620f362815ca4e969135d772a62c8e81a7d7c86))
* correct write outcomes, scope creation, and read projections ([#69](https://github.com/knowttl/technitium-axi/issues/69)) ([7f85ead](https://github.com/knowttl/technitium-axi/commit/7f85ead3b6fb5101f29b44c9edfdaf188464e1f6))
* license the package under MIT ([#65](https://github.com/knowttl/technitium-axi/issues/65)) ([a3ed653](https://github.com/knowttl/technitium-axi/commit/a3ed65384f5f274d4b37bc36d9c9072e0179ce8b))
* prevent offline journey TLS failures after clock adjustments ([#63](https://github.com/knowttl/technitium-axi/issues/63)) ([6205aa1](https://github.com/knowttl/technitium-axi/commit/6205aa19c8f634bffa2ed6abe1d3075e549e150f))
