# Enesthesia ICU Simulation Suite (Modular Edition)

A zero-build, static browser-based ICU simulation platform combining a **Bedside Multiparameter Patient Monitor**, **ICU Mechanical Ventilator**, **Smart IV Infusion & Pharmacology Engine**, and **Live Arterial Blood Gas (ABG)** model—separated cleanly into HTML, CSS, and JavaScript files.

## Folder Structure

```text
enesthesia-icu-suite/
├── index.html          # Page 1 (Home Lobby) + Page 2 (Split/Monitor/Vent Workspace) + Modals
├── css/
│   ├── base.css        # Dark clinical theme variables, buttons, modals, popovers, scrollbars
│   ├── lobby.css       # Home / Lobby hero, live miniature preview, Faculty & Participant cards
│   └── workspace.css   # Monitor proportional rows, drag resizers, Ventilator & Faculty console
└── js/
    ├── config.js       # Optional Firebase config, 8 ICU scenarios, 7 IV pumps, 8 stat boluses
    ├── physiology.js   # Cardiopulmonary coupling, ventilator mechanics, PK/PD drug kinetics, ABG & alarms
    ├── waveforms.js    # Crisp no-glow 60 FPS high-DPI canvas renderers (Monitor + Vent + P-V/F-V loops)
    ├── audio.js        # Web Audio SpO2-pitched QRS pulse beeps & clinical alarms with volume controls
    ├── sync.js         # Local BroadcastChannel + WebRTC (PeerJS zero-DB) + Firebase Firestore + QR modal
    └── app.js          # UI controller, URL routing, draggable row heights, custom drug builder, debrief export
```

## Quick Start

1. **Run Locally:** Unzip the folder and double-click `index.html` in any modern browser (Chrome, Edge, Safari, Firefox). No Node.js, npm, or build tools are required.
2. **Deploy Free on GitHub + Cloudflare Pages / Netlify:**
   - Upload the contents of `enesthesia-icu-suite/` (`index.html`, `css/`, `js/`) to the root of your GitHub repository or drag-and-drop the folder into Cloudflare Pages / Netlify.
   - Leave **Build command** blank and **Output directory** as `/` (or blank).
3. **Optional Firebase Cloud Sync (Best for Hospital Wi-Fi & 50+ Tablets):**
   - Open `js/config.js` and paste your 6-line `FIREBASE_CONFIG` from the Firebase Console.
   - Enable **Cloud Firestore** with read/write access for the `enesthesia_sessions` collection.

> **Disclaimer:** Simulation only · Not for clinical use. All physiological and pharmacological curves are educational approximations.
