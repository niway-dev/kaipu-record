# Changelog

## [0.16.0](https://github.com/niway-dev/kaipu-record/compare/web-v0.15.0...web-v0.16.0) (2026-12-31)


### Features

* **cloud:** release Kaipu Cloud with its variables taken from Infisical ([#894](https://github.com/niway-dev/kaipu-record/issues/894)) ([e13da18](https://github.com/niway-dev/kaipu-record/commit/e13da185ff3e58e1e7f101f24c7b8291127d5739))
* **cloud:** serve /api/v1 and discovery from Convex ([#877](https://github.com/niway-dev/kaipu-record/issues/877)) ([7bb0a0a](https://github.com/niway-dev/kaipu-record/commit/7bb0a0aface1a1ee3a342288e75e7fcd632498c6))
* **desktop:** support a cloud server with no storage cap ([#874](https://github.com/niway-dev/kaipu-record/issues/874)) ([429b8b0](https://github.com/niway-dev/kaipu-record/commit/429b8b023c452f217934c98403912ff93c5bab24))
* **web:** serve Kaipu Cloud from kaipu.app ([#902](https://github.com/niway-dev/kaipu-record/issues/902)) ([f53cd6a](https://github.com/niway-dev/kaipu-record/commit/f53cd6aee61c55a3a6a049dd5f91aa41af63047b))


### Bug Fixes

* **auth:** harden authentication and upgrade vulnerable dependencies [NIW2-324] ([#278](https://github.com/niway-dev/kaipu-record/issues/278)) ([0d6a128](https://github.com/niway-dev/kaipu-record/commit/0d6a128f5e79599e2ef3aafc91567cea6af08a81))
* **web:** fall back to the dark theme on a badly encoded theme cookie ([#871](https://github.com/niway-dev/kaipu-record/issues/871)) ([798703d](https://github.com/niway-dev/kaipu-record/commit/798703d82099d4b9c388343c93667dafdfd0e8b4)), closes [#821](https://github.com/niway-dev/kaipu-record/issues/821)


### Performance Improvements

* **test:** add renderer-node Vitest project and scope web-hono tsconfigPaths ([#833](https://github.com/niway-dev/kaipu-record/issues/833)) ([eb895bc](https://github.com/niway-dev/kaipu-record/commit/eb895bceed25a5ed114b8428038b5025551fa9f1))

## [0.15.0](https://github.com/niway-dev/kaipu-record/compare/web-v0.14.0...web-v0.15.0) (2026-12-12)


### Features

* **web:** offer Linux AppImage, deb and rpm downloads on kaipu.app ([#792](https://github.com/niway-dev/kaipu-record/issues/792)) ([ab868e1](https://github.com/niway-dev/kaipu-record/commit/ab868e115d8555a3458ae3b7c07dcd5f7ce0ffe5))


### Bug Fixes

* **web:** the home export card quotes the desktop's 30 fps rates again ([#808](https://github.com/niway-dev/kaipu-record/issues/808)) ([d6afa1b](https://github.com/niway-dev/kaipu-record/commit/d6afa1bd5b3a7f1521f2d70046880dcc8c13b8df))

## [0.14.0](https://github.com/niway-dev/kaipu-record/compare/web-v0.13.0...web-v0.14.0) (2026-11-22)


### Features

* **web:** list the desktop 0.18 features and correct the privacy claim ([3840308](https://github.com/niway-dev/kaipu-record/commit/38403080efee0cdfd41f773d673ee1670f145712))
* **web:** one Capture chapter, live onboarding demos, export and Private beta roadmap (NIW2-897) ([#711](https://github.com/niway-dev/kaipu-record/issues/711)) ([b1b60bb](https://github.com/niway-dev/kaipu-record/commit/b1b60bb308809209edef4feab73c8f8593c9b6a8))
* **web:** show visitors the features shipped in desktop 0.15–0.18 and stop overclaiming privacy ([60194ee](https://github.com/niway-dev/kaipu-record/commit/60194ee7e40b7ef72ec583741ad0f81c64b8e120))

## [0.13.0](https://github.com/niway-dev/kaipu-record/compare/web-v0.12.1...web-v0.13.0) (2026-11-13)


### Features

* **desktop:** add an instant capture shortcut ([93ea999](https://github.com/niway-dev/kaipu-record/commit/93ea99945de936e2b1c48602732e661a6ef6e5fa))

## [0.12.1](https://github.com/niway-dev/kaipu-record/compare/web-v0.12.0...web-v0.12.1) (2026-11-11)


### Bug Fixes

* **web:** English text on the share image ([2796ca0](https://github.com/niway-dev/kaipu-record/commit/2796ca0069b48c7b8c3944f1a7820085ad77a461))
* **web:** English text on the share image ([d8826a3](https://github.com/niway-dev/kaipu-record/commit/d8826a3934a2963c0c55146535990004f664658c))

## [0.12.0](https://github.com/niway-dev/kaipu-record/compare/web-v0.11.0...web-v0.12.0) (2026-11-10)


### Features

* **web:** Kaipu Black on the landing's own palette (NIW2-617) ([2fc77b6](https://github.com/niway-dev/kaipu-record/commit/2fc77b695f07a285206dad10ca0ffaef8580b8b6))
* **web:** Kaipu Black on the landing's own palette (NIW2-617) ([66e6f93](https://github.com/niway-dev/kaipu-record/commit/66e6f93ee9ce91c44a6f121471a981feb65b104d))


### Bug Fixes

* **web:** theme-color and token comments follow Kaipu Black (NIW2-617) ([28197bf](https://github.com/niway-dev/kaipu-record/commit/28197bf8d3c7db9541c38c1193c91e567a8e3a83))


### Performance Improvements

* **desktop:** move to React 19.3.1 so dev drags stop freezing on long takes ([da70552](https://github.com/niway-dev/kaipu-record/commit/da70552544dab6c59ac5e9f35d500464ff48db6a))

## [0.11.0](https://github.com/niway-dev/kaipu-record/compare/web-v0.10.0...web-v0.11.0) (2026-10-20)


### Features

* **i18n:** copy for the Kaipu Dashboard design in en and es ([af3b0b0](https://github.com/niway-dev/kaipu-record/commit/af3b0b070d6483b28654765401dfe867dadb53a3))
* **i18n:** copy for the Kaipu Web Auth sign-in pages in en and es ([74ba553](https://github.com/niway-dev/kaipu-record/commit/74ba553cbc5826183e27fbefde7c98b65f7c40da))
* NIW2-471 land desktop sign-in through the browser on main ([#333](https://github.com/niway-dev/kaipu-record/issues/333) + [#332](https://github.com/niway-dev/kaipu-record/issues/332)) ([9ae765b](https://github.com/niway-dev/kaipu-record/commit/9ae765b4de06e451ee94dd1f51f8a8d0ea67c486))
* **web-hono:** dashboard from the Kaipu Dashboard design ([bdf03cc](https://github.com/niway-dev/kaipu-record/commit/bdf03cc67f450dd2fb6c08ceb763d69a0e832dd1))
* **web-hono:** dashboard from the Kaipu Dashboard design (NIW2-475) ([41fbbba](https://github.com/niway-dev/kaipu-record/commit/41fbbba50c740f3dd39a817ff881631ac0d50555))
* **web-hono:** Google sign-in button always on ([dde268b](https://github.com/niway-dev/kaipu-record/commit/dde268b1f7767ee5529bce63719977f5c517b0ec))
* **web-hono:** Google sign-in button always on (remove VITE_GOOGLE_AUTH_ENABLED) ([b501231](https://github.com/niway-dev/kaipu-record/commit/b501231e0ed12138253f19d4a4623075625b678a))
* **web-hono:** sign-in and sign-up from the Kaipu Web Auth design ([9e8f8da](https://github.com/niway-dev/kaipu-record/commit/9e8f8da458572aac416dfca366ffaeb4e2a7dddc))
* **web-hono:** sign-in and sign-up from the Kaipu Web Auth design, email verification by link ([5e4422e](https://github.com/niway-dev/kaipu-record/commit/5e4422ee004953fe7b1dcdfc464646b73dd988c5))
* **web:** add Sign in / Dashboard link to the landing nav ([8de68c0](https://github.com/niway-dev/kaipu-record/commit/8de68c00e0a5f2cd9b10d0756c589b525b4335ba))
* **web:** add Sign in / Dashboard link to the landing nav ([4f56dcf](https://github.com/niway-dev/kaipu-record/commit/4f56dcfe8221393c15df8654f723cc3763cc19c3))
* **web:** cookieless PostHog analytics for auth pages and download clicks, Windows on the home (NIW2-477) ([f8e5099](https://github.com/niway-dev/kaipu-record/commit/f8e50990b0509212a9c8eba65e3af554fab1a815))
* **web:** cookieless PostHog analytics for auth pages and download clicks, Windows on the home (NIW2-477) ([38ca777](https://github.com/niway-dev/kaipu-record/commit/38ca777519aefb98f6a5810a30e9336e098efcbe))


### Bug Fixes

* **kaipu:** NIW2-232 unify plan information (Free 250 MB) ([5eddfd0](https://github.com/niway-dev/kaipu-record/commit/5eddfd0d917e7c50723ecdde557336a392aaf8ca))
* **web-hono:** plan names on the dashboard and account page come from the plan table ([dbf1da9](https://github.com/niway-dev/kaipu-record/commit/dbf1da9c493c0022e127570655b506de4b027574))
* **web:** give the auth form column more room ([e246bb2](https://github.com/niway-dev/kaipu-record/commit/e246bb283e5745ffc60e0bb6ad495c04c23cfa55))
* **web:** rebalance the auth split so the form gets more room ([5f0bab5](https://github.com/niway-dev/kaipu-record/commit/5f0bab527b69daf036fcac9581a3c66b3d49512a))

## [0.10.0](https://github.com/niway-dev/kaipu-record/compare/web-v0.9.0...web-v0.10.0) (2026-10-19)


### Features

* **i18n:** dashboard copy in en and es, and the /dashboard route slices ([a3e7349](https://github.com/niway-dev/kaipu-record/commit/a3e7349f09039d0c7e8c94b6066552cacf4a3f33))
* NIW2-219 Continue with Google and safe account linking ([12c6426](https://github.com/niway-dev/kaipu-record/commit/12c6426d3dd4ae95d60e91b779176444c6cc5def))
* NIW2-219 Google in Sign-in methods and the desktop hint ([911c1f2](https://github.com/niway-dev/kaipu-record/commit/911c1f2d24a5d7021e318f1a5810784af919e11b))
* **roadmap:** refresh the public roadmap (2026-10-14) ([1dcb64f](https://github.com/niway-dev/kaipu-record/commit/1dcb64f45028184fd89ec8f1685f0aef873c05d3))
* **roadmap:** refresh the public roadmap against what shipped ([58459b6](https://github.com/niway-dev/kaipu-record/commit/58459b66d89b78940c3c4e975b9371d0bea6e084))
* **roadmap:** refresh the public roadmap against what shipped ([7e4fbd3](https://github.com/niway-dev/kaipu-record/commit/7e4fbd3add6c6fea98908b79239ab8d5e4eb5661))
* **web-hono:** /dashboard hub with home, profile, settings and recordings ([1b2fdd8](https://github.com/niway-dev/kaipu-record/commit/1b2fdd895f75a846017999060a6399a9a0cacf27))
* **web-hono:** authenticated /account page ([77c675b](https://github.com/niway-dev/kaipu-record/commit/77c675b9367379858e4109745fb3845afc7d5078))
* **web-hono:** authenticated /account page (profile, sign-in methods, plan and storage) ([408d55b](https://github.com/niway-dev/kaipu-record/commit/408d55b765e49eb8ff8d745344a6aa74fadf2981))
* **web-hono:** header logo opens the dashboard when signed in ([cc18c8a](https://github.com/niway-dev/kaipu-record/commit/cc18c8a99d205f65ab88931b7ae988b57c2a5883))
* **web-hono:** NIW2-219 Continue with Google on login and signup ([a109c77](https://github.com/niway-dev/kaipu-record/commit/a109c7715ffbc90c85370aedfcde9782c5b5f8f5))
* **web-hono:** NIW2-470 /dashboard hub with profile, settings and recordings ([94adcc3](https://github.com/niway-dev/kaipu-record/commit/94adcc307bab371ee96e4289e7313b43f6660584))
* **web-hono:** resolve every post-sign-in destination in one helper ([f93ed8d](https://github.com/niway-dev/kaipu-record/commit/f93ed8d6db983d3c248f391e7b447a708a5c5fec))
* **web-hono:** return to the requested page after sign-in ([8e0c6f7](https://github.com/niway-dev/kaipu-record/commit/8e0c6f7e33f8f0e53dc98791c8118e93f760df08))
* **web-hono:** send / to the dashboard for a valid session ([9440323](https://github.com/niway-dev/kaipu-record/commit/9440323b94f5ccf8d80b0db964e343a6d942deb2))
* **web:** /features page, the full catalogue of what Kaipu ships ([7e2e0fa](https://github.com/niway-dev/kaipu-record/commit/7e2e0faaca620d79ea161744ce6569f671a1db53))
* **web:** /features page, the full catalogue of what Kaipu ships ([1857556](https://github.com/niway-dev/kaipu-record/commit/18575563073956ec6a00bb31db81300fa61aa122))
* **web:** catalogue the screenshot modes, quiet capture and the 0.11–0.13 desktop features ([06bd9c6](https://github.com/niway-dev/kaipu-record/commit/06bd9c6e05a4ad9e0b7a1dfb215dbb3729044bd5))
* **web:** catalogue the screenshot modes, quiet capture and the 0.11–0.13 desktop features ([06581ab](https://github.com/niway-dev/kaipu-record/commit/06581ab8fd7c90032aae436a6af6fdc1f9e3b423))
* **web:** Download for Windows (beta) with the SmartScreen note ([2cf43ba](https://github.com/niway-dev/kaipu-record/commit/2cf43ba475725952e47e4027a2172a7f2a7d835d))
* **web:** Download for Windows (beta) with the SmartScreen note ([938088c](https://github.com/niway-dev/kaipu-record/commit/938088ce70dffae3c2fd53215a345e8965011db5))
* **web:** roadmap with a state per platform ([385c66a](https://github.com/niway-dev/kaipu-record/commit/385c66a70409f812eaffdd6e741307f68c9b367c))
* **web:** roadmap with a state per platform ([6c5434f](https://github.com/niway-dev/kaipu-record/commit/6c5434f3bbe62039ae6c4429271f9b3610599b4a))


### Bug Fixes

* **auth:** adapt NIW2-219 Google linking to better-auth 1.7 ([d4ae12d](https://github.com/niway-dev/kaipu-record/commit/d4ae12d9788a42b858f847d61ca781e6b90702f4))
* **web-hono:** check redirect control characters without a regex ([a5610ea](https://github.com/niway-dev/kaipu-record/commit/a5610eaa3f1dafad1bd4c85b6c0231a918c7d14e))
* **web:** fit the roadmap on a laptop screen ([f0622f8](https://github.com/niway-dev/kaipu-record/commit/f0622f8bb2c6f3a5f7d15951c77cded10ccc2e46))
* **web:** glass top bar once the page scrolls ([913140b](https://github.com/niway-dev/kaipu-record/commit/913140b4a0a38d0f22b4367494ab493a9f78bd18))
* **web:** top bar shows the same three tabs on every marketing page ([f52e365](https://github.com/niway-dev/kaipu-record/commit/f52e3658978cc928c3c744b0010cea124fb4dcc5))

## [0.9.0](https://github.com/niway-dev/kaipu-record/compare/web-v0.8.0...web-v0.9.0) (2026-10-05)


### Features

* **brand:** @kaipu/brand, one logo system shared by desktop and web ([70d196e](https://github.com/niway-dev/kaipu-record/commit/70d196ee66474a61be0e59caa2a791413d1677ac))
* **experiment:** one StyleX button shared by web and the desktop renderer ([be6eed7](https://github.com/niway-dev/kaipu-record/commit/be6eed7b6264fce1caddd5b6b1f6bb7460ba4e32))
* **experiment:** the shared probe mounts on both main screens ([2f6bacb](https://github.com/niway-dev/kaipu-record/commit/2f6bacbe433b5d77f60227de81bf382a618bf657))
* free local recordings, Kaipu identity, and growth strategy ([d2c3345](https://github.com/niway-dev/kaipu-record/commit/d2c33458d74b1b43e9e1d5c910ae164ea5aee74d))
* **styles:** StyleX stages 0-1 — the proven pipeline and typed literal tokens with a light theme ([2deb9ec](https://github.com/niway-dev/kaipu-record/commit/2deb9ecf75de9c8763d89e5acae4d3d94a0fc24e))
* **tokens:** stage 1 — literal typed tokens and the generated light theme ([90c733c](https://github.com/niway-dev/kaipu-record/commit/90c733c785cd41835f4eb2619bfe76c7c58e1304))
* **tokens:** typed StyleX token references, generated from the same source ([0554710](https://github.com/niway-dev/kaipu-record/commit/055471061567e41373440e6a2ac406d9e423ee64))
* **ui:** stage 2b part 2 — shared navigation rail and a real-components landing shot ([97c2212](https://github.com/niway-dev/kaipu-record/commit/97c2212c440993a6593a13e02066a908d384e844))
* **ui:** the shared Button becomes an atom, with the boundary that makes it shareable ([0b6f4c4](https://github.com/niway-dev/kaipu-record/commit/0b6f4c4593d3b0a9ceb6fbc4c0a9ba2cf7202bc0))
* **web:** brand marks and the landing design system foundation ([4dc9206](https://github.com/niway-dev/kaipu-record/commit/4dc92064da31c8f9bae7b2a8d0563ed4ea6a13fd))
* **web:** hero with the app mockup, top bar, and the moments intro ([cac1fe8](https://github.com/niway-dev/kaipu-record/commit/cac1fe808c700e82cea3caa1b36cb448c672f04f))
* **web:** Kai on camera — the recording illustration's bubble shows the fox instead of a placeholder ([6f4b0c3](https://github.com/niway-dev/kaipu-record/commit/6f4b0c3eed97c315d72dc03eb775453d5c7b6305))
* **web:** Kai's moods — the menu-bar marks, tappable, instead of one still fox ([e9568ea](https://github.com/niway-dev/kaipu-record/commit/e9568eab70bf29414443304c284a4741ea5b338f))
* **web:** marketing home, Kai branding, and conversion audit ([08d4b52](https://github.com/niway-dev/kaipu-record/commit/08d4b526e0e4c0a6f7baa09d8c6910ed9532123c))
* **web:** meet Kai — the fox and the name's origin as the home's third section ([d1dd99c](https://github.com/niway-dev/kaipu-record/commit/d1dd99c5281e9e01361816c9bbb170eb5c9d0065))
* **web:** mobile layout — chapter strip, sticky CTA, and a different ask ([4d87bc7](https://github.com/niway-dev/kaipu-record/commit/4d87bc714449a444bbe6844b7d5045cbe25b6b25))
* **web:** new home shell, chapter rail and hero ([0c55049](https://github.com/niway-dev/kaipu-record/commit/0c550495c10466a68cbd0b85ff9d879125da42d5))
* **web:** the closing's mark is Kai's done moment, not the app icon again ([9af7743](https://github.com/niway-dev/kaipu-record/commit/9af77438968e2f1bec748c7417e94fee61057317))
* **web:** the four chapters, with their product mockups in HTML ([788432d](https://github.com/niway-dev/kaipu-record/commit/788432d70e3f24603e893c53ab16700fd238cb06))
* **web:** the fox everywhere the web still showed the old play-mark ([b83266b](https://github.com/niway-dev/kaipu-record/commit/b83266ba8d8a8bef5f6bf98987b033ebb45a643f))
* **web:** the fox everywhere the web still showed the old play-mark ([7dd5330](https://github.com/niway-dev/kaipu-record/commit/7dd5330af3be032292f9adba07f11cab792528e1))
* **web:** the home meets Kai, speaks Spanish and turns light ([d5d8ae4](https://github.com/niway-dev/kaipu-record/commit/d5d8ae479ea75309d087a0a8617b7229578cad5b))
* **web:** the home speaks Spanish and turns light, on purpose ([8916d4f](https://github.com/niway-dev/kaipu-record/commit/8916d4f71b88957c8bb5859a79e7f5b02829c1e3))
* **web:** the landing's product shot renders the real @kaipu/ui components ([df6efee](https://github.com/niway-dev/kaipu-record/commit/df6efeec2f49b82cd92877af88c1834bf80c5b70))
* **web:** the moments intro is a band, not a second opening screen ([bc9fe83](https://github.com/niway-dev/kaipu-record/commit/bc9fe834ad22b762c71481a3cc40f57a0027e2fc))
* **web:** the rail names a chapter on hover instead of permanently ([fb43e4d](https://github.com/niway-dev/kaipu-record/commit/fb43e4d2247045a82d3546ea986d0bd35b791d70))
* **web:** Your files, the closing CTA and the footer ([d1dbaf5](https://github.com/niway-dev/kaipu-record/commit/d1dbaf5f5c8abbf81d713556bb8d85b8fc32d2be))


### Bug Fixes

* **ci:** the web preview emits a version URL, and says so when it cannot ([976105a](https://github.com/niway-dev/kaipu-record/commit/976105a769cc84828aff913cfe1835266cdae4cd))
* **ci:** the web preview emits a version URL, and says so when it cannot ([82d4002](https://github.com/niway-dev/kaipu-record/commit/82d40024c20a6b6cca8a67579cfc0c566782fe9c))
* **experiment:** the probe clears the fixed nav, and dev matches the scanner ([13d9633](https://github.com/niway-dev/kaipu-record/commit/13d9633a52272ee40df6c485a24adc88a0af2cb8))
* **experiment:** the web probe actually clears the fixed nav ([ad8c70e](https://github.com/niway-dev/kaipu-record/commit/ad8c70ece5371e838399f634e7ec3ea4cd8d80c1))
* **landing:** read the real keyboard shortcuts instead of typed glyphs ([5fcf402](https://github.com/niway-dev/kaipu-record/commit/5fcf4026945429a281d1ea48e05f7ef02b61176b))
* **landing:** read the real keyboard shortcuts instead of typed glyphs ([dac5772](https://github.com/niway-dev/kaipu-record/commit/dac577283635cf92704d9daffb810b64e2891a59))
* **web:** drop the rail's floating label, and approve the shared shortcuts ([9ed5a6c](https://github.com/niway-dev/kaipu-record/commit/9ed5a6cfabdb5289d91b3ff24be49cf1dc1cf643))
* **web:** restore the moments headline, reveal mockups on scroll, contain overflow ([9d8a956](https://github.com/niway-dev/kaipu-record/commit/9d8a956135b58cb7b9177de293f041d521c99cf1))
* **web:** the first paint agrees with the theme instead of flashing dark ([78f6dea](https://github.com/niway-dev/kaipu-record/commit/78f6deacbd97123a2b8c6712c98e6f2fc16eb9b1))
* **web:** the hero fits a laptop, and the bar sits on the page's grid ([97aed58](https://github.com/niway-dev/kaipu-record/commit/97aed58c5701301e76ece6b5053889bb0a25b446))
* **web:** the moments band and Kai get room to be separate sections ([75d4aa5](https://github.com/niway-dev/kaipu-record/commit/75d4aa50736d6e64e8d717c00a35f8f10215e699))


### Performance Improvements

* **web-hono:** hydrate below-the-fold landing sections lazily ([818ad04](https://github.com/niway-dev/kaipu-record/commit/818ad04446a220945421ea636ffd5ee3bcf33ae6))
* **web-hono:** landing critical path diet (lazy hydration, lean root, WebP foxes) ([6b5e75f](https://github.com/niway-dev/kaipu-record/commit/6b5e75f22013d035f7c338ef11f2d593bdafc0af))
* **web-hono:** put the root on a diet ([762ca6b](https://github.com/niway-dev/kaipu-record/commit/762ca6b6d988ba1718d6818fd4bd10087439962f))

## [0.8.0](https://github.com/csdev19/kaipu-record-monorepo/compare/web-v0.7.0...web-v0.8.0) (2026-09-19)


### Features

* **web:** public roadmap page at /roadmap ([9ff2a92](https://github.com/csdev19/kaipu-record-monorepo/commit/9ff2a92bc929d616c8c502b2a0d0d9a9d2ca1e17))
* **web:** public roadmap page at /roadmap ([b1ecd49](https://github.com/csdev19/kaipu-record-monorepo/commit/b1ecd4991b23f7a7e3a20617625558707906d46d))


### Bug Fixes

* **web-hono:** give the dev Worker its env instead of the parent process ([b91ee91](https://github.com/csdev19/kaipu-record-monorepo/commit/b91ee91655d452b73c0da5ee780d32da61c74b4e))
* **web-hono:** give the dev Worker its env instead of the parent process ([20df0f2](https://github.com/csdev19/kaipu-record-monorepo/commit/20df0f212f1186d6ee69edb85b3dd5b5d87fee7a))
* **web:** one header per public page, and English as the default locale ([d955a26](https://github.com/csdev19/kaipu-record-monorepo/commit/d955a26a6dff1ac078b2c3fe993df459f069c1c9))
* **web:** one header per public page, and English as the default locale ([4df313c](https://github.com/csdev19/kaipu-record-monorepo/commit/4df313c4c9b9a86ae1c437c1ec22919fa38455ba))

## [0.7.0](https://github.com/csdev19/kaipu-record-monorepo/compare/web-v0.6.0...web-v0.7.0) (2026-09-19)


### Features

* **console:** add the Kaipu Console app ([5463632](https://github.com/csdev19/kaipu-record-monorepo/commit/5463632e520cd5e2c075c825c94eaaa2d1ffd008))
* **email:** transactional email with Resend (verification + password reset) ([ecdc957](https://github.com/csdev19/kaipu-record-monorepo/commit/ecdc9571ef5e43377ce30371fe78defaaf6eee63))
* **secrets:** source local env from Infisical, drop dotenvx ([c6a81c1](https://github.com/csdev19/kaipu-record-monorepo/commit/c6a81c19eac4423b46605d614fd4e3cb4d183c45))
* **secrets:** source local env from Infisical, drop dotenvx ([e24c9d9](https://github.com/csdev19/kaipu-record-monorepo/commit/e24c9d9fd56b21a1cb117750e6aa147eac80f1ff))
* **web:** forgot-password, reset-password and email-verified pages ([b8f8b37](https://github.com/csdev19/kaipu-record-monorepo/commit/b8f8b377a328c9ee3bc0f42376eccdfe401ac889))


### Bug Fixes

* **secrets:** do not couple builds to the Infisical CLI ([fd32f0d](https://github.com/csdev19/kaipu-record-monorepo/commit/fd32f0d0c2056a3e106c5cc3ea5d26d4d981f415))
* **secrets:** scope env per consumer instead of fetching everything ([700b193](https://github.com/csdev19/kaipu-record-monorepo/commit/700b193233e982b41abb91bcfd50d57e979fcafe))

## [0.6.0](https://github.com/csdev19/kaipu-record-monorepo/compare/web-v0.5.0...web-v0.6.0) (2026-09-15)


### Features

* **web:** Kaipu logo, favicons and SEO metadata ([4a2b5f9](https://github.com/csdev19/kaipu-record-monorepo/commit/4a2b5f9466babb1af4ff9b0b3524494ded8fe4eb))
* **web:** SEO metadata, favicons, share image, sitemap and robots ([9727b95](https://github.com/csdev19/kaipu-record-monorepo/commit/9727b9588973176fd52b98bdca0b962b8b6358f5))
* **web:** show the Kaipu mark in the header, landing and favicon ([bf81554](https://github.com/csdev19/kaipu-record-monorepo/commit/bf815547e5257a1d083e2ba7dc40f6373f9385d5))

## [0.5.0](https://github.com/csdev19/kaipu-record-monorepo/compare/web-v0.4.0...web-v0.5.0) (2026-09-15)


### Features

* cloud recordings — accounts + R2 presigned upload (backend) ([#53](https://github.com/csdev19/kaipu-record-monorepo/issues/53)) ([ed4b815](https://github.com/csdev19/kaipu-record-monorepo/commit/ed4b815a560713cfc92c42f2571cdf6a75ea3588))
* **legal:** terms, privacy, Cloud and cookies pages ([972100e](https://github.com/csdev19/kaipu-record-monorepo/commit/972100ee622c37d8da07b2f5f48ffd0886eceaf8))
* **legal:** terms, privacy, Cloud and cookies pages with sign-up links ([5f27325](https://github.com/csdev19/kaipu-record-monorepo/commit/5f2732508d33e3ccc794450cda408dcd85da42b8))
* plan entitlements (free/pro) + template cleanup ([e93cfb4](https://github.com/csdev19/kaipu-record-monorepo/commit/e93cfb4520f5c3eb58ce0b54a78be12838a439ba))
* **web:** add a recordings page, replacing the removed /todos route ([e38e77b](https://github.com/csdev19/kaipu-record-monorepo/commit/e38e77bb6ebb56398affbbc0da290cd6e3318e81))

## [0.4.0](https://github.com/csdev19/kaipu-record-monorepo/compare/web-v0.3.0...web-v0.4.0) (2026-07-10)


### Features

* **landing:** hero + feature demo clips (bundled, optimized) ([#47](https://github.com/csdev19/kaipu-record-monorepo/issues/47)) ([f218468](https://github.com/csdev19/kaipu-record-monorepo/commit/f2184681a68815f433d27a69c8c3c0ce4028c463))

## [0.3.0](https://github.com/csdev19/kaipu-record-monorepo/compare/web-v0.2.0...web-v0.3.0) (2026-07-10)


### Features

* **landing:** feature showcase with looping video demos ([#45](https://github.com/csdev19/kaipu-record-monorepo/issues/45)) ([e310c45](https://github.com/csdev19/kaipu-record-monorepo/commit/e310c455b7a925492dc63d9e70158e6c92937395))
* **tokens:** real light palette + landing theme toggle (PR2) ([#39](https://github.com/csdev19/kaipu-record-monorepo/issues/39)) ([66ab002](https://github.com/csdev19/kaipu-record-monorepo/commit/66ab002e8f25fee041e104755e3aa9b95af4560b))
* **tokens:** shared @kaipu/tokens design-tokens package (PR1 — dark, zero visual change) ([#38](https://github.com/csdev19/kaipu-record-monorepo/issues/38)) ([081d4e3](https://github.com/csdev19/kaipu-record-monorepo/commit/081d4e38070dbe2d80f6853d0308cf41636f837a))

## [0.2.0](https://github.com/csdev19/kaipu-record-monorepo/compare/web-v0.1.1...web-v0.2.0) (2026-07-07)


### Features

* **i18n:** Stage 2 — propagate translations to every page & feature (es/en) ([#32](https://github.com/csdev19/kaipu-record-monorepo/issues/32)) ([2423794](https://github.com/csdev19/kaipu-record-monorepo/commit/24237940c94023684610d460871e590b4b8cec9a))
* **i18n:** web + desktop i18n foundation (Stage 1 — wire) ([#31](https://github.com/csdev19/kaipu-record-monorepo/issues/31)) ([5598122](https://github.com/csdev19/kaipu-record-monorepo/commit/559812250f7ad0e690195553b20de9e975f96928))
