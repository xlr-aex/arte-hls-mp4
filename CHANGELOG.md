# Changelog

## 2.0.0

- Ré-multiplexage HLS CMAF non chiffré en MP4 standard (AAC/HEVC intacts).
- Détection automatique du flux via les requêtes réseau de la page.
- Sélection de qualité (1080p/720p/432p) et piste audio française prioritaire.
- Écriture directe sur disque (`showSaveFilePicker`), fallback RAM limité à 900 Mo.
- Progression, copie du manifeste, annulation, panneau overlay isolé (Shadow DOM).
