# Diagnóstico y avisos de Ignite Music Desktop

En la página principal del lanzador, abre **Diagnóstico → Rendimiento y avisos**. Una línea horizontal en una lectura indica que aún falta el dato. El monitor solo trabaja mientras el lanzador tiene el servicio en ejecución. No consulta el túnel público.

## Recursos

El gráfico cubre el último minuto con una muestra cada cinco segundos. La primera lectura establece la referencia de CPU. Se identifica el proceso del bot y sus descendientes, incluidos los fragmentos de Discord, FFmpeg y yt-dlp. Se excluyen el propio lanzador, el túnel y los procesos ajenos al servicio.

- La CPU es el incremento del tiempo de procesador de los procesos observados en dos muestras consecutivas, dividido por el tiempo transcurrido y el número de procesadores lógicos.
- La memoria es la suma de los conjuntos de trabajo en MiB. Puede incluir memoria compartida más de una vez. Un proceso de vida corta puede terminar entre dos muestras.
- La API indica la duración de una petición HTTP al puerto de inicio del servicio en 127.0.0.1. La medición de Discord usa el mayor ping reciente de los fragmentos conectados al gateway. No indica latencia de voz.
- Si el equipo bloquea la consulta local de procesos, los campos de recursos quedan sin datos. La interfaz sigue mostrando el resto del diagnóstico.

## Reproducción

El servicio compatible envía mediciones al lanzador mediante el canal privado de procesos. Las medidas corresponden a la última reproducción detectada y los contadores se acumulan desde el arranque en todos los servidores. No se incluyen canciones, URL, identificadores de cuenta, credenciales ni audio. No hay un endpoint de diagnóstico público.

| Lectura | Cómo se interpreta |
|---|---|
| Resolución | Desde la solicitud hasta resolver la pista o lista. No mide solo la descarga del archivo. |
| FFmpeg hasta PCM | Desde la llamada para iniciar el proceso hasta el primer bloque de audio PCM. |
| Primer audio | Desde una solicitud de inicio inmediato hasta el estado local de reproducción. Se omite si la pista esperó en la cola. |
| Entre canciones | Desde el fin de una pista hasta el inicio local de la siguiente en la misma cola. |
| Pico y RMS | Primeras 2.048 muestras como máximo del primer bloque PCM de FFmpeg, antes de normalizar y aplicar volumen. Se expresan en dBFS. No son LUFS ni pico verdadero. |
| Normalización | Estado detectado en la cadena de la última pista. Antes de recibir esa información se muestra la configuración de arranque. |
| Cortes y recuperación | Detección de fin prematuro existente en el bot, intentos automáticos y reanudaciones que volvieron al estado de reproducción. No detecta cada microcorte de red. |
| Errores | Fallos de resolución y de reproducción agrupados por proveedor conocido. |

Para verificar qué oye una persona y cuándo lo oye, hace falta una medición independiente desde otro receptor de Discord. Las métricas locales no verifican la entrega por la red.

## Notificaciones

Las siete categorías se configuran individualmente y se guardan en el perfil de Desktop. Los avisos son silenciosos y dependen de los permisos de Windows. Las repeticiones se limitan a una por minuto por categoría, a cuatro horas por oferta de actualización y a diez minutos por aviso de recursos. El consumo sostenido requiere tres lecturas consecutivas de al menos 80 % de CPU o 1.536 MiB. La parada manual no genera un aviso de desconexión.

## Verificación local

- `npm test` valida los cálculos, los eventos, la persistencia y los canales IPC.
- `npm start -- --smoke-diagnostics` abre una ventana oculta en desarrollo con un perfil temporal, sin red ni bot. Comprueba la vista, ambos temas y las preferencias.
- `npm run dist:win -- --publish never --config.directories.output=dist/diagnostics-1.1.1` prepara el instalador local. El repositorio del servicio debe estar en el commit fijado en `service-source.json`.
- En un equipo de prueba con Windows, comprobar el aviso nativo al iniciar el servicio y la ausencia del aviso al desactivar esa categoría. En un canal de prueba, comparar dos canciones seguidas y el estado de normalización con los ajustes de arranque.
