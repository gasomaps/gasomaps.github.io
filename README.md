# Gasomaps

Mapa de precios de las gasolineras de España y las mejores opciones cerca de ti.

- `web/`: la app.
- `robot/actualizar.ps1`: descarga los precios del Ministerio y guarda una copia. Si falla, se conserva la anterior.
- `.github/workflows/publicar.yml`: ejecuta el robot cada media hora y publica la app.
- `.github/workflows/mantener.yml`: guarda una copia semanal para que GitHub no desactive las tareas programadas.
- `puente/`: pieza en Vercel (Fráncfort) que pide los precios al Ministerio, que no responde a GitHub. Se publicó a mano: un cambio aquí no se aplica solo.

La ubicación se usa solo en el dispositivo: no se guarda ni se envía.

Fuente de los precios: Ministerio para la Transición Ecológica y el Reto Demográfico.
Mapa: MapLibre, OpenFreeMap, OpenMapTiles y OpenStreetMap.
