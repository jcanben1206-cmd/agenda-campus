#!/usr/bin/env bash
set -euo pipefail

proyecto="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
web="$proyecto/Web/dist"
for archivo in index.html planner.js; do
  if [[ ! -r "$web/$archivo" ]]; then
    echo "No se puede leer $web/$archivo" >&2
    exit 1
  fi
done

abrir_archivo() {
  echo "Se abre la vista sin servidor. La conexión automática con Moodle requiere el servidor local." >&2
  exec xdg-open "$web/index.html"
}
if [[ ${1:-} == --archivo ]]; then abrir_archivo; fi

cd "$proyecto/Server"
url=http://127.0.0.1:8772
# Usar Node instalado en el sistema o el entorno de ejecución disponible en este equipo.
runtime=/usr/lib/chatgpt/resources/cua_node
if ! command -v node >/dev/null || ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major < 22 || (major === 22 && minor < 16) ? 1 : 0)'; then
  if [[ ! -x "$runtime/bin/node" ]]; then
    echo "Para sincronizar Moodle necesitas Node.js 22.16 o posterior y npm." >&2
    abrir_archivo
  fi
  export PATH="$runtime/bin:$PATH"
fi

servidor_listo() {
  node -e '
    fetch("http://127.0.0.1:8772/health", {redirect:"error", signal:AbortSignal.timeout(1000)})
      .then(response => response.json())
      .then(data => process.exit(data.ok && data.calendarApi && data.localAgenda ? 0 : 1))
      .catch(() => process.exit(1))'
}
if servidor_listo; then exec xdg-open "$url/"; fi

if ! node --input-type=module -e 'await import("./moodle.mjs"); await import("./database.mjs"); await import("./background.mjs")' 2>/dev/null; then
  if command -v npm >/dev/null; then
    gestor=(npm)
  elif [[ -r "$runtime/lib/node_modules/corepack/dist/corepack.js" ]]; then
    gestor=(node "$runtime/lib/node_modules/corepack/dist/corepack.js" npm@10.9.2)
  else
    echo "Falta npm para instalar las dependencias de Moodle." >&2
    abrir_archivo
  fi
  echo "Preparando las dependencias de Agenda Campus…"
  if ! COREPACK_ENABLE_AUTO_PIN=0 "${gestor[@]}" ci --omit=dev --ignore-scripts --no-audit --no-fund --fetch-retries=1; then
    echo "No se pudieron instalar las dependencias. Comprueba la conexión a npm." >&2
    abrir_archivo
  fi
fi

node server.mjs --local &
servidor=$!
trap 'kill "$servidor" 2>/dev/null || true' EXIT
trap 'exit 0' INT TERM
for intento in {1..25}; do
  if ! kill -0 "$servidor" 2>/dev/null; then break; fi
  if servidor_listo; then
    echo "Agenda Campus en $url/ · Mantén abierta esta terminal. Ctrl+C para cerrar."
    xdg-open "$url/" || echo "Abre $url/ en el navegador."
    wait "$servidor"
    exit 0
  fi
  sleep 0.2
done
echo "No se pudo iniciar el servidor local de Moodle en el puerto 8772." >&2
exit 1
