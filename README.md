# Tracción · dinamómetro

PWA para la báscula Bluetooth Weiheng WH-C06: lectura en directo, test de fuerza máxima por mano
y sesiones con temporizador que graban la curva fuerza-tiempo.

## Publicar en GitHub Pages
1. Crea un repositorio nuevo (p. ej. `traccion`) y sube todos estos archivos a la raíz.
2. Settings → Pages → Source: "Deploy from a branch", rama `main`, carpeta `/ (root)`.
3. Abre `https://<tu-usuario>.github.io/traccion/` en Chrome para Android.

## Primera vez en el móvil
1. Chrome: `chrome://flags/#enable-experimental-web-platform-features` → Enabled → reiniciar Chrome.
2. Bluetooth y Ubicación activados. Concede a Chrome el permiso de "Dispositivos cercanos".
3. Abre la app, menú ⋮ → "Instalar aplicación" / "Añadir a pantalla de inicio".
4. Enciende la báscula, pulsa "Conectar báscula" y elige el dispositivo "IF_B7…". No hay que emparejarla en Android.

## Al publicar cambios
Sube los archivos nuevos y cambia `VERSION` en `sw.js`.

Lectura del protocolo WH-C06 basada en Grip Connect (BSD-2-Clause, © Stevie-Ray Hartog).
