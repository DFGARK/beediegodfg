/** @type {import('next').NextConfig} */
// ATTENDVO se publica como sitio estatico (Render Static Site): toda la app corre en el navegador
// y habla con la API. `trailingSlash` genera carpeta/index.html para cada pagina, que cualquier
// servidor estatico sirve sin reglas especiales.
const nextConfig = {
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
};
module.exports = nextConfig;
