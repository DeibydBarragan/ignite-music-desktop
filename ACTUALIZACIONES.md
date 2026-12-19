# Publicar actualizaciones de Ignite Music

Desktop 1.1.0 es la primera versión con el nuevo actualizador. Quienes usen 1.0.3 o una versión anterior necesitan ejecutar una vez el nuevo instalador cuando el bot esté detenido. Se mantienen el identificador de la aplicación y el perfil local. La web se despliega por separado.

## Primera beta pública

- [Desktop 1.1.1-beta.1](https://github.com/DeibydBarragan/ignite-music-desktop/releases/tag/v1.1.1-beta.1) se publicó desde la etiqueta `v1.1.1-beta.1` y conserva el servicio base 17.0.0.
- [Servicio 17.0.1-beta.1](https://github.com/DeibydBarragan/ignite-music/releases/tag/service-v17.0.1-beta.1) se publicó desde la etiqueta `service-v17.0.1-beta.1`.
- GitHub Actions tiene un secreto `IGNITE_SIGNING_KEY` distinto por repositorio. Desktop utiliza `WIN_BETA_CSC_LINK` y `WIN_BETA_CSC_KEY_PASSWORD` exclusivamente en versiones beta. El certificado autofirmado de prueba vence el 17 de junio de 2027. Windows puede advertir que el editor no está verificado. Usa solo las descargas del repositorio y comprueba su integridad. Mantén el almacén de confianza de Windows sin cambios.
- SHA-256 del instalador de Windows de la primera beta: `199991A37A10184E7421CE709C7BDA8EF43DA409BF3CA167605018129DE15020`.
- Los commits de las dos etiquetas se publicaron sin cambiar las ramas principales. Antes de preparar otra versión incorpora los cambios de cada etiqueta o del árbol local equivalente. El certificado de producción todavía está pendiente.

## Preparación de futuras publicaciones

1. Integra los cambios de Desktop en `DeibydBarragan/ignite-music-desktop` y los de la rama `integration/desktop-node` en `DeibydBarragan/ignite-music`. Comprueba que los commits que etiquetes incluyan sus respectivos flujos de GitHub Actions. Los dos repositorios deben permitir leer sus publicaciones sin autenticación.
2. Conserva `src/main/update-keys.json` en Git. Las dos claves privadas ya se generaron para esta instalación de desarrollo y están cifradas con DPAPI en `.data/signing`. Necesitarás el mismo usuario de Windows en este equipo para descifrarlas. Guarda una copia recuperable en un gestor de secretos antes de distribuir la aplicación. Evita cualquier cambio de claves inadvertido. Los clientes instalados solo confiarán en las claves públicas que recibieron.
3. Las claves ya están configuradas. Solo para aprovisionar de nuevo los dos repositorios desde Desktop, con GitHub CLI autenticado y permiso de administración de secretos, ejecuta `./scripts/configure-signing.ps1`. Este paso envía cada clave privada a su propio repositorio como secreto de Actions `IGNITE_SIGNING_KEY`. No las intercambies. El script de inicialización solo sirve para una instalación de desarrollo completamente nueva.
4. En los secretos de Actions de Desktop configura `WIN_CSC_LINK` con el PFX de firma de código de Windows codificado en Base64 y `WIN_CSC_KEY_PASSWORD` con su contraseña. La compilación para publicar exige firma de Windows. Las compilaciones locales de prueba pueden carecer de ella.
5. Limita la creación de etiquetas de publicación a responsables de confianza. Revisa los cambios del flujo antes de ejecutarlo con secretos. Los manifiestos de actualización usan Ed25519 y cubren versión, plataforma, archivo, tamaño y SHA-512. Los clientes nunca reciben claves privadas ni tokens de GitHub.

## Lanzar una versión

Ejecuta los comandos en la rama correspondiente, con los cambios ya confirmados e integrados y el árbol limpio. Publicar una etiqueta activa GitHub Actions. Un push normal no actualiza instalaciones.

| Componente | Versión de ejemplo | Etiqueta |
| --- | --- | --- |
| Desktop | 1.1.1 | `v1.1.1` |
| Servicio | 17.0.1 | `service-v17.0.1` |
| Desktop beta | 1.1.1-beta.1 | `v1.1.1-beta.1` |
| Servicio beta | 17.0.1-beta.1 | `service-v17.0.1-beta.1` |

Para pasar de una beta a su estable, usa la versión explícita, por ejemplo `npm version 1.1.1` en Desktop o `npm version 17.0.1 --tag-version-prefix=service-v` en el servicio. Para las siguientes versiones, `npm version patch` crea el commit y la etiqueta. Para el servicio usa `npm version patch --tag-version-prefix=service-v`. En cada repositorio envía el commit y la etiqueta con `git push origin HEAD --follow-tags`. Puedes sustituir `patch` por una versión concreta de la tabla.

Cada etiqueta debe corresponder a la versión de package.json y ser nueva. Usa un commit independiente para cada beta y prueba el canal Beta con perfiles de prueba antes de publicar la estable. Los clientes estables descartan las betas. Volver al canal estable espera una versión superior sin forzar descensos.

Ambos flujos esperan los paquetes de Windows y Linux antes de crear la publicación. El servicio usa archivos .tar.gz y manifiestos firmados por plataforma. Desktop genera instaladores, mapas diferenciales cuando corresponda, manifiestos y metadatos de electron-updater. El flujo manual de Desktop sirve para compilar desde una rama sin publicar. El servicio base incorporado al instalador se fija en `service-source.json`. Actualiza su commit cuando quieras incluir una base más reciente en instalaciones nuevas.

## Verificación y recuperación

- Usa dos versiones sucesivas de prueba. Una instalación local de 1.1.0 solo detecta versiones superiores. Para la siguiente prueba usa 1.1.1-beta.2 y el bot de test. Para validar el backend, aumenta su versión respecto a la que aparece en Configuración.
- Abre **Configuración → Actualizaciones** y elige Beta. Verifica la búsqueda manual, la descarga y el historial. El lanzador en desarrollo desactiva las consultas remotas. La aplicación empaquetada busca al abrir y cada cuatro horas si la preferencia está activa.
- Con música sonando, la descarga puede continuar. La instalación automática del servicio solo se hace con el proceso detenido. Reiniciar manualmente con el bot activo requiere confirmación y una cola vacía verificable en el servidor configurado. Si el bot está en varios servidores, comprueba también los demás antes de confirmar.
- El servicio se comprueba en el siguiente inicio. Una vez que el proceso informa que la API está escuchando, debe responder a los controles de salud durante al menos diez segundos. Ante un fallo se recupera la copia anterior y se evita reinstalar automáticamente la versión fallida. El historial muestra el resultado. Una interrupción voluntaria aplaza la validación.
- **Restaurar servicio anterior** recupera la última copia disponible. Si retiraste una versión de Desktop defectuosa, publica una corrección con un número superior. Para una interrupción urgente conserva el instalador anterior firmado.
- Verifica en Windows y Linux la instalación, el reinicio, la reproducción de audio y la conexión del túnel con credenciales de prueba. En Linux el lanzador necesita `cloudflared` accesible en PATH si no se incluye en resources/bin.
