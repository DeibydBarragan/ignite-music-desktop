# Plan para completar Ignite Music Desktop

## Estado inicial

El bot Node y el frontend ya están publicados en sus respectivas ramas `main`. Desktop sigue siendo principalmente el lanzador de Electron y todavía no incluye las vistas web de música, soundboard, TTS y comandos de voz. El empaquetador se está actualizando para incluir una revisión verificable del bot Node.

## Fase 1 — Cerrar la base del servicio

- Revisar y confirmar los cambios del empaquetador.
- Fijar el commit y la versión del bot que incluirá cada instalador.
- Hacer que la compilación falle si falta el bot o sus dependencias; no generar servicios de marcador de posición.
- Evitar que un bot del instalador reemplace una versión más reciente instalada mediante actualización.
- Probar instalación inicial, actualización y reversión del servicio.

**Entrega:** instalador reproducible con versión y commit del bot identificables.

## Fase 2 — Prototipo de integración del frontend

- **Prototipo implementado:** el lanzador abre el panel web en una ventana propia de Electron con sandbox, aislamiento de contexto y sin integración preload.
- En desarrollo usa `http://localhost:3000`; la aplicación empaquetada abre `https://ignite-frontend-wine.vercel.app/` por defecto. `IGNITE_FRONTEND_URL` puede sobrescribirlo y producción requiere HTTPS.
- La navegación permanece en el origen del panel y los enlaces externos HTTPS se abren en el navegador del sistema.
- El BFF web conserva la resolución del bot mediante el latido de `bot_status` en Supabase; Electron no entrega secretos al panel.
- Pendiente de completar: prueba manual con login, arranque del bot local, conexión por túnel y estados offline.

**Entrega parcial:** integración segura y configurable lista para pruebas manuales. La fase no se considera cerrada hasta validar el flujo contra el origen de producción.

## Fase 3 — Estructura y diseño visual

- Separar la navegación entre **Panel de control** y **Servicio y configuración**.
- Alinear pantallas nativas con la web: superficies grises, acento verde, tipografía, bordes y estados.
- Añadir temas claro y oscuro con preferencia persistente.
- Adaptar cargas, errores, avisos y foco visible.
- Revisar ventanas pequeñas, escalado de Windows y teclado.

**Entrega:** experiencia visual coherente entre vistas nativas y panel integrado.

## Fase 4 — Paridad funcional

1. **Música:** búsqueda, reproductor, cola, recomendaciones y playlists.
2. **Soundboard:** biblioteca, actividad, archivos, clips de YouTube, editor de onda y vista previa.
3. **Voz y TTS:** frases, historial y reproducción.
4. **Comandos de voz:** diccionario público y ajustes/consola según permisos y modo desarrollador.
5. **Operación local:** controles del bot, túnel, registros y mantenimiento de extractores.

Para cada bloque, validar permisos, estados de carga, errores, reconexión y persistencia. Reutilizar componentes web cuando sea viable.

**Entrega:** matriz de funciones y dependencias completada; flujos principales operativos desde Desktop.

## Fase 5 — Operación y actualizaciones

- Mostrar por separado las versiones de Desktop, bot incluido y bot instalado.
- Separar la actualización de Desktop de la actualización del bot.
- Mantener independiente la actualización de `yt-dlp`.
- Preservar credenciales, cookies, registros y preferencias desde Desktop 1.0.0.
- Validar reinicios, cierre a bandeja, apagado ordenado y recuperación de una actualización fallida.

**Entrega:** actualizaciones verificables sin perder datos ni reemplazar accidentalmente una versión más nueva.

## Fase 6 — Validación del instalador

- Ejecutar pruebas de Desktop, bot y frontend usando las versiones fijadas.
- Compilar e instalar el paquete Windows en una instalación limpia.
- Actualizar una instalación de Desktop 1.0.0.
- Probar audio en Discord, clips, TTS, voz, túnel, reconexión y modo sin internet.
- Inspeccionar temas claro/oscuro y tamaños de ventana; corregir defectos y repetir verificaciones afectadas.

**Entrega:** candidato de publicación con evidencia de instalación y actualización.

## Fase 7 — Publicación

- Incrementar la versión de Desktop según el alcance final.
- Publicar notas con versiones compatibles de Desktop, bot y frontend.
- Publicar primero una versión de prueba, verificar instalación y luego publicar la estable.

**Entrega:** release descargable y verificable.

## Orden de ejecución

Cerrar primero la Fase 1. Después validar el prototipo de integración antes de migrar todas las vistas. No publicar Desktop hasta completar la validación del instalador.
