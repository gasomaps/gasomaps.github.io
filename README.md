# Gasomaps

Mapa de precios de las gasolineras de España y las más baratas en el radio que elijas.

- `web/`: la app.
- `robot/actualizar.ps1`: descarga los precios del Ministerio y guarda una copia. Si falla, se conserva la anterior.
- `.github/workflows/publicar.yml`: ejecuta el robot cada hora y publica la app.

La ubicación se usa solo en el dispositivo: no se guarda ni se envía.

Fuente de los precios: Ministerio para la Transición Ecológica y el Reto Demográfico.
Mapa: MapLibre, OpenFreeMap, OpenMapTiles y OpenStreetMap.
