# Forever Mobile Native Release Guide

Forever wraps the `web/dist` bundle in Capacitor 8 (`app.forever.iq`) for native iOS (`ios/`, Swift Package Manager) and Android (`android/`, Gradle) builds with OLED `#000000` chrome, native haptics, and Android back-button navigation.

## Prerequisites

- Node.js 22+
- Backend and web dependencies installed (`npm install && npm --prefix web install`)
- iOS: macOS with Xcode 16+ (or Xcode 27+)
- Android: JDK 21 and Android SDK (platform 36 and build-tools 36.0.0)

## Configure Native API Origin

On the web PWA, API calls default to relative `/api/...` paths. For native iOS and Android binaries, set `VITE_API_BASE_URL` before building `web/dist` so WKWebView and Android WebView talk directly to your HTTPS Forever backend:

```bash
VITE_API_BASE_URL=https://api.forever.example npm run mobile:sync
```

For live-reload development against a local Vite server on your LAN:

```bash
CAPACITOR_SERVER_URL=http://192.168.1.50:5186 npx cap sync
```

Clear `CAPACITOR_SERVER_URL` before creating release builds so the binary loads bundled local assets from `web/dist`.

## One-Command Scripts

```bash
npm run mobile:sync      # Build web/dist and sync iOS + Android projects
npm run mobile:ios       # Build web/dist, sync iOS, and open Xcode
npm run mobile:android   # Build web/dist, sync Android, and open Android Studio
npm run mobile:apk       # Build web/dist, sync Android, and compile debug APK
```

## iOS: Simulator & TestFlight / App Store

### Local iOS Simulator Build (CLI)

```bash
VITE_API_BASE_URL=https://api.forever.example npm --prefix web run build
npx cap sync ios
xcodebuild -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Debug \
  -sdk iphonesimulator \
  -derivedDataPath ios/DerivedData \
  CODE_SIGNING_ALLOWED=NO build
```

Or open Xcode directly with `npm run mobile:ios`, pick an iOS Simulator or connected iPhone, and press Run.

### TestFlight & App Store Archive

1. Open `ios/App/App.xcodeproj` in Xcode (`npm run mobile:ios`).
2. Select the `App` target, go to **Signing & Capabilities**, choose your Apple Developer Team, and confirm Bundle Identifier `app.forever.iq`.
3. Bump `MARKETING_VERSION` and `CURRENT_PROJECT_VERSION` for each upload.
4. Select **Any iOS Device (arm64)** and run **Product -> Archive -> Distribute App -> App Store Connect** (for TestFlight and App Store review).

> **StoreKit 2 Billing Note (Apple App Store):** Digital subscriptions and credit packs sold inside an iOS App Store build must use Apple In-App Purchase (**StoreKit 2**) with server-side App Store Server API / JWS transaction verification (or follow Apple's region-specific external purchase link entitlement rules). Keep Stripe Checkout for web and non-App-Store distributions.

## Android: Google Play Store (`.aab`)

### 1. Create a Release Keystore (Once)

Store your keystore and passwords outside git:

```bash
keytool -genkeypair -v \
  -keystore forever-release.jks \
  -alias forever \
  -keyalg RSA -keysize 2048 -validity 10000
```

### 2. Build Signed Android App Bundle (`.aab`)

```bash
VITE_API_BASE_URL=https://api.forever.example npm --prefix web run build
npx cap sync android
cd android
JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}" \
ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}" \
./gradlew bundleRelease \
  -Pandroid.injected.signing.store.file=/path/to/forever-release.jks \
  -Pandroid.injected.signing.store.password="$FOREVER_KEYSTORE_PASS" \
  -Pandroid.injected.signing.key.alias=forever \
  -Pandroid.injected.signing.key.password="$FOREVER_KEY_PASS"
```

Output bundle: `android/app/build/outputs/bundle/release/app-release.aab`. Upload this `.aab` to Google Play Console (Internal Testing, Closed Testing, or Production). For Google Play digital goods, wire Google Play Billing where Play policy requires it.

## Solana Mobile dApp Store (0% Fee `.apk`)

The Solana Mobile dApp Store (Saga / Seeker) charges 0% platform fee and accepts signed release `.apk` artifacts directly, allowing Stripe Checkout and native Solana billing flows without Play Store billing fees.

### 1. Build Signed Release `.apk`

```bash
VITE_API_BASE_URL=https://api.forever.example npm --prefix web run build
npx cap sync android
cd android
JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}" \
ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}" \
./gradlew assembleRelease \
  -Pandroid.injected.signing.store.file=/path/to/forever-release.jks \
  -Pandroid.injected.signing.store.password="$FOREVER_KEYSTORE_PASS" \
  -Pandroid.injected.signing.key.alias=forever \
  -Pandroid.injected.signing.key.password="$FOREVER_KEY_PASS"
```

Output APK: `android/app/build/outputs/apk/release/app-release.apk`.

### 2. Verify Signature & Publish

```bash
"${ANDROID_HOME:-$HOME/Library/Android/sdk}/build-tools/36.0.0/apksigner" verify \
  android/app/build/outputs/apk/release/app-release.apk
```

Submit the verified signed `app-release.apk` (with `app.forever.iq` metadata and icons) through the Solana Mobile dApp Store Publisher Portal or `dapp-store` CLI.
