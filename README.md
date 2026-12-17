# Agenda Campus

## Abrir la agenda local en Linux

Desde la carpeta del proyecto ejecuta `./abrir.sh`. Mantén abierta la terminal mientras usas [Agenda Campus](http://127.0.0.1:8772/). Si cambias el servidor, detén el proceso anterior con Ctrl+C y vuelve a ejecutar el script. Se necesita Node.js 22.16 o posterior y npm para instalar las dependencias.

Entra con Moodle Sevilla. Al abrir la agenda con una sesión válida, verás la última lectura guardada mientras se actualizan los datos. La primera respuesta puede contener fechas pendientes de verificación. Si la sesión de EducaAnd caduca o se reinicia el servidor, puede hacer falta volver a entrar.

- **Preparar** crea una tarea personal con pasos editables. Entrega el trabajo en Moodle y comprueba allí su estado.
- **Exámenes** permite distribuir repasos y anotar resultados. En **Mi plan → Notas** puedes simular la siguiente calificación con los pesos de tu asignatura.
- **Mi plan** incluye horarios para varios días, sesiones de concentración y filtros por plazo, duración o prioridad. Ctrl+K abre la búsqueda general.

Con una sesión local y sin `EXAMS_DATABASE_URL`, el servidor usa SQLite en `~/.local/share/agenda-campus/agenda.sqlite` o en `$XDG_DATA_HOME/agenda-campus/agenda.sqlite`. Conserva el plan y los exámenes por cuenta. Cerrar sesión mantiene esos registros en el equipo. Las agendas compartidas requieren PostgreSQL. Como invitado los datos se guardan en el navegador. Los archivos exportados pueden contener notas y apuntes personales.

Para ejecutar las pruebas desde la raíz con las dependencias instaladas usa `node --test Server/*.test.mjs Server/*.test.cjs`. Las pruebas usan datos ficticios y bases temporales.

## Google Classroom en la web

En **Ajustes → Google Classroom**, pulsa **Conectar con Google** y selecciona tu cuenta de alumno. También puedes acceder desde la pantalla inicial con **Usar Google Classroom**. En **Tareas** verás la asignatura, el plazo y el estado de cada entrega. El título abre la actividad en Classroom. Las actividades con plazo aparecen en tu calendario personal y las demás en **Sin fecha límite**. Pulsa **Actualizar Classroom** para consultar los cambios. Al recargar la página o desconectar Classroom se borran de la memoria de la página las tareas de Google y el token.

Para activar la conexión en GitHub Pages:

1. En Google Cloud habilita **Google Classroom API** y configura la pantalla de consentimiento. Añade los permisos de lectura `https://www.googleapis.com/auth/classroom.courses.readonly` y `https://www.googleapis.com/auth/classroom.coursework.me.readonly`. Si el proyecto externo está en pruebas, añade las cuentas de prueba autorizadas.
2. Crea un cliente OAuth de tipo **Aplicación web**. En **Orígenes autorizados de JavaScript** añade el origen de Pages, por ejemplo `https://jcanben1206-cmd.github.io`, sin la ruta del repositorio. Para pruebas locales añade el origen con su puerto.
3. En GitHub, abre **Settings → Secrets and variables → Actions → Variables** y crea `GOOGLE_CLASSROOM_CLIENT_ID` con el ID público del cliente web. Ejecuta **Publish Agenda Campus** para incorporarlo a la web publicada. Para probar en local, introduce el ID en el atributo `content` de la etiqueta `google-classroom-client-id` de `Web/dist/index.html`.

La conexión usa el [flujo de autorización de Google Identity Services para aplicaciones web](https://developers.google.com/identity/oauth2/web/guides/use-token-model).

## Avisos con la agenda cerrada

El flujo **Check Moodle in the background** está programado cada cinco minutos para la cuenta del propietario configurada en Render. GitHub puede retrasar las ejecuciones. Render inicia sesión en EducaAnd con las credenciales configuradas allí y consulta la API del calendario de Moodle. GitHub identifica cada ejecución ante Render y conserva el calendario, las entregas y las suscripciones push en un artefacto cifrado. La primera lectura establece la referencia para los avisos.

Entra con tu usuario y contraseña de EducaAnd en **Entrar con Moodle**. La cuenta que coincide con la configurada en Render recibe el calendario del proceso en segundo plano. Para recibir avisos, pulsa **Ajustes → Cuenta de Moodle Sevilla → Activar avisos con la agenda cerrada** en cada dispositivo. En iPhone, añade la web a la pantalla de inicio y ábrela desde ahí para permitir avisos. Las demás cuentas se sincronizan con la agenda abierta.

## Abrir desde GitHub Pages

En **Calendario → Agendas compartidas**, crea una agenda con tu cuenta de Moodle, por ejemplo «Exámenes», e invita a tus amigos con su usuario de EducaAnd. Cada amigo puede aceptar la invitación en esa misma sección. Todos los miembros pueden añadir exámenes y actividades con fecha y hora. Al seleccionar una agenda verás su lista de actividades. También aparecen en la vista mensual y en la agenda del día. Los eventos personales de Moodle y los exámenes personales siguen siendo privados.

Esta función reutiliza `EXAMS_DATABASE_URL` y crea las tablas `agenda_groups`, `agenda_group_members` y `agenda_group_events` al arrancar el servicio o al recibir una solicitud.

En **Exámenes**, los dispositivos conectados a la misma cuenta de EducaAnd comparten la lista privada de Agenda Campus. Las altas y bajas se envían al guardar, al recuperar la conexión y al abrir Exámenes o Calendario. Cada navegador incorpora los exámenes que ya tenía guardados para esa cuenta al conectarse por primera vez. Los exámenes de invitado se conservan en su navegador.

El servidor usa la variable privada `EXAMS_DATABASE_URL` para conectar a PostgreSQL. Concede a su usuario acceso a la base dedicada de Agenda Campus y permiso para crear la tabla `agenda_exams`. Para conexiones externas, utiliza la URL con TLS del proveedor. Las credenciales de PostgreSQL se configuran solo en el servicio de Render.

El flujo **Publish Agenda Campus** publica `Web/dist` mediante GitHub Actions. En el repositorio de GitHub, selecciona **Settings → Pages → Source → GitHub Actions** y ejecuta el flujo en la rama principal. Abre la URL que muestra la publicación.

Para conectar Moodle en la web alojada, recarga la extensión en `chrome://extensions` y abre **Detalles → Opciones de extensión**. En **GitHub Pages**, pega la URL publicada y pulsa **Vincular web**. Autoriza el dominio en Chrome y recarga la web. La extensión entrega los datos de Moodle al navegador desde su almacenamiento local. GitHub Pages sirve la interfaz estática.

El sitio de GitHub Pages es visible públicamente en la configuración habitual. La publicación contiene la interfaz web. Si utilizas la extensión, las credenciales se guardan en Chrome. Los exámenes y calendarios importados manualmente desde la dirección anterior pertenecen a ese origen del navegador y tienes que volver a añadirlos o importarlos en la dirección nueva.

### Sincronizar desde un servidor privado

Los estudiantes de Moodle Sevilla pueden usar **Entrar con Moodle** en la web con su propio usuario y contraseña. El servidor lee los meses actual y siguiente a través de la sesión de EducaAnd y consulta los estados en las fichas de tarea. Cada cuenta tiene su propio espacio de exámenes. **Mantener mi sesión en este dispositivo** conserva el acceso de Agenda Campus al cerrar el navegador hasta 30 días. Con la casilla desactivada, el acceso dura hasta 12 horas y pertenece a la pestaña. Si se pierde la sesión del servidor, la web puede volver a entrar con el gestor de contraseñas cuando el navegador lo permita. En otros casos solicitará el acceso de nuevo. **Cerrar sesión de Moodle** elimina el acceso guardado en la agenda. La comprobación programada del propietario funciona independientemente del navegador.

El acceso con clave de Render sigue disponible para la configuración inicial del propietario.

1. En Render, crea un **Blueprint** desde este repositorio. El archivo `render.yaml` crea un servicio web con una API protegida por una clave de acceso.
2. En el formulario de Render, introduce `MOODLE_USERNAME` y `MOODLE_PASSWORD` como variables de entorno. Render genera `AGENDA_ACCESS_KEY`. Las tres variables se configuran en Render y sus valores quedan fuera del repositorio.
3. Abre Agenda Campus y ve a **Ajustes → Cuenta de Moodle Sevilla → Conectar servidor privado**. Pega la dirección del servicio de Render y el valor de `AGENDA_ACCESS_KEY`. Pulsa **Conectar y actualizar**.
4. Comprueba que aparecen tus fechas y estados. Con la clave activa y la pestaña abierta, la agenda revisa Moodle aproximadamente cada 10 minutos. Las tareas nuevas generan un aviso en la agenda. Para recibir avisos de escritorio en Chrome, pulsa **Activar avisos de escritorio** y concede permiso. **Actualizar ahora** permite iniciar una comprobación manual.

El navegador conserva la clave de acceso durante la sesión de la pestaña y guarda en este dispositivo los meses ya sincronizados. Render consulta el mes actual y el siguiente bajo demanda. Cada lectura correcta actualiza esos meses y conserva el historial de meses anteriores. Al desconectar el servidor se borra la copia local. El acceso real depende de que EducaAnd admita el inicio de sesión desde Render.

## Demo web local para Windows

Para consultar los datos reales en este PC, desde la carpeta `Server` instala las dependencias con `npm ci` (Node.js 22.16 o posterior) y ejecuta `npm run local`. Abre `http://127.0.0.1:8772/` y pulsa **Entrar con Moodle**. El servidor escucha solo en este PC. Inicia sesión en EducaAnd, lee el mes actual y el siguiente mediante la API del calendario de Moodle y consulta las fichas de entrega con la misma sesión. **Cerrar sesión de Moodle** cierra la conexión de la agenda. Para detener el servidor pulsa Ctrl+C en su terminal.

1. En el Explorador de archivos, abre la carpeta `Web` y haz doble clic en **Abrir en Windows.cmd**. Se abre tu navegador habitual en `http://127.0.0.1:8765/`.
2. Deja abierta la ventana del servidor mientras usas la demo. Los exámenes se guardan en el navegador. Cierra la ventana del servidor cuando termines.

El lanzador de Windows sirve la web solo en ese ordenador.

### Actualizar desde Moodle Sevilla en Chrome

1. Abre `chrome://extensions`, activa **Modo de desarrollador** y pulsa **Cargar descomprimida**. Selecciona la carpeta `Web/chrome-extension`.
2. Abre o recarga Agenda Campus en `http://127.0.0.1:8765/` con el mismo Chrome.
3. En Agenda Campus, abre **Calendario → Sincronización con Moodle → Abrir el calendario de Moodle Sevilla**. Inicia sesión en el portal y entra en la vista mensual de tu calendario general. Si tras iniciar sesión llegas al inicio de Moodle, vuelve a pulsar el enlace.
4. La extensión comprueba el mes actual y el siguiente al abrir el calendario mensual de Moodle. Con esa pestaña cerrada, puedes comprobar los cambios en **Ajustes → Cuenta de Moodle Sevilla → Actualizar ahora**. El botón usa una pestaña temporal que se cierra al terminar. Los eventos y estados solo se vuelven a guardar cuando cambian.

Si ya tenías cargada la extensión, pulsa **Recargar** en `chrome://extensions`, confirma el acceso adicional al portal oficial de EducaAnd si Chrome lo pide y recarga la agenda y el calendario de Moodle una vez. Si guardaste tus credenciales con el gestor de Chrome y este rellena el formulario oficial en segundo plano, la extensión intenta enviarlo una vez por caducidad. Si Chrome exige interacción, vuelve a entrar desde Moodle. La extensión guarda el resultado de la sincronización y el indicador de intento en el navegador.

Para guardar las credenciales directamente en la extensión, entra en **Ajustes → Cuenta de Moodle Sevilla → Configurar acceso automático** desde Agenda Campus. El formulario se abre en una página de la extensión. Los datos se guardan cifrados en este perfil de Chrome y se usan en el formulario oficial de EducaAnd durante una actualización en segundo plano. Puedes borrarlos desde ese mismo formulario.

En **Ajustes → IA local** puedes activar Gemini Nano de Chrome. Con la opción activa, se realiza una sola comprobación al abrir o recargar la agenda. El modelo resume únicamente las diferencias detectadas y requiere una versión compatible de Chrome y la descarga inicial del modelo. La extensión maneja el inicio de sesión. El modelo trabaja con títulos, fechas y estados.

La extensión utiliza el calendario mensual que Moodle muestra en el navegador. Los meses se sustituyen al volver a abrirlos y prevalecen sobre el archivo importado para ese mismo mes. Para las entregas del mes actual y el siguiente, también consulta la ficha de la tarea y clasifica los estados reconocidos como entregada, borrador o sin entregar. Las tareas cuyo estado no se pudo leer aparecen en **Sin verificar**. Las fechas leídas de la vista mensual representan días completos. Quitar la extensión de Chrome borra su calendario guardado.

### Importar el calendario de Moodle

Inicia sesión en Moodle desde tu navegador. En **Calendario → Exportar calendario**, elige los eventos y el periodo y pulsa **Exportar** para descargar el archivo `.ics`. En Agenda Campus, selecciona ese archivo en **Calendario → Sincronización con Moodle**.

Los eventos quedan guardados en el navegador junto a tus exámenes. Cada nueva importación reemplaza la anterior. Los archivos `.ics` contienen fechas de eventos, y el estado de entrega se sigue consultando en Moodle.

## Prueba opcional en iPhone

1. En el Explorador de archivos, abre la carpeta `Web` y haz doble clic en **Probar en iPhone.cmd**. Deja abierta la ventana. Si Windows pregunta por el firewall, permite el acceso en la red privada donde vas a hacer la prueba.
2. Conecta el PC y el iPhone a la misma Wi-Fi. En Safari, escribe la dirección **En Safari** de la interfaz Wi-Fi que aparece en la ventana, incluido `http://` y el puerto.
3. Guarda un examen y comprueba que aparece en el calendario. Los exámenes se conservan en Safari para esa dirección. Cierra la ventana de Windows cuando termines.

En Safari puedes importar un calendario de Moodle y guardar exámenes en el navegador. La sincronización automática de la web requiere la extensión de Chrome en Windows.

En el PC también puedes abrir `Web/dist/index.html` para ver la demo directamente. Usa la dirección HTTP que imprime el lanzador para probar el guardado tal como se usa desde el móvil.

## Proyecto iOS

Prototipo nativo para iPhone con SwiftUI. Requiere iOS 17 o posterior.

## Probar el prototipo

1. Abre `AgendaCampus.xcodeproj` en Xcode desde un Mac.
2. Selecciona el esquema `AgendaCampus` y un simulador de iPhone. Ejecuta la app con ⌘R. Para probar en un iPhone físico, selecciona tu equipo en **Signing & Capabilities**.
3. Abre **Tareas** y activa **Solo pendientes** para ver las entregas de ejemplo. En **Calendario** puedes consultar las actividades de cada día.
4. Crea un examen en **Exámenes** y activa los avisos en **Ajustes**. Para comprobar un aviso en un iPhone, programa un examen para una hora y dos minutos más tarde, concede permiso a la app y mándala a segundo plano. El aviso de una hora se programa para unos dos minutos después.

## Conectar Moodle

Introduce en **Ajustes** la dirección HTTPS base del centro y un token de servicios web de una cuenta de prueba. El servicio REST debe permitir `mod_assign_get_assignments` y `mod_assign_get_submission_status` para esa cuenta. Usa la dirección final del sitio, incluidos los directorios si los hay. La app envía el token en el cuerpo de la petición y lo mantiene en memoria durante la sesión.

La sincronización manual carga las actividades de tipo **Tarea** disponibles para la cuenta. El estado «Sin verificar» indica que Moodle no devolvió información suficiente para confirmar la entrega. El filtro de pendientes y sus recordatorios se basan en estados confirmados. Las tareas sincronizadas y los exámenes que añadas se guardan en el dispositivo.

iOS programa los avisos locales de una hora y 24 horas para plazos futuros. También avisa al vencimiento si la tarea figuraba como pendiente en la última sincronización. El prototipo programa hasta 60 avisos próximos y actualiza la programación al cambiar los datos o al volver a la app. Los cambios que el centro haga en Moodle aparecen tras volver a sincronizar.

## Camino hacia App Store

- Probar con el Moodle del centro y validar borradores, entregas grupales, ampliaciones de plazo y permisos de estudiantes.
- Definir cómo iniciarán sesión los estudiantes en función del acceso que permita el centro. Decidir cómo se detectarán los cambios en Moodle con la app cerrada y, si se necesitan avisos remotos, implementar un servicio de sincronización con APNs.
- Elegir el identificador definitivo, añadir el icono y preparar la información de privacidad y los materiales de App Store Connect. Distribuir primero por TestFlight para probar en dispositivos reales.
