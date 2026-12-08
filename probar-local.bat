@echo off
chcp 65001 >nul
title ATTENDVO - prueba local (NO toca produccion)
cd /d "%~dp0"
echo.
echo === ATTENDVO: prueba local de calendario y registro masivo ===
echo Usa una base de datos NUEVA en tu computadora. No toca Supabase ni produccion.
echo.

where docker >nul 2>nul
if errorlevel 1 (
  echo [X] Falta Docker Desktop. Instalalo desde https://www.docker.com/products/docker-desktop , abrelo y vuelve a ejecutar este archivo.
  pause & exit /b 1
)
docker info >nul 2>nul
if errorlevel 1 (
  echo [X] Docker Desktop esta instalado pero apagado. Abrelo, espera a que diga "running" y vuelve a ejecutar.
  pause & exit /b 1
)

echo [1/5] Base de datos de prueba...
docker start attendvo-test-db >nul 2>nul
if errorlevel 1 (
  docker run -d --name attendvo-test-db -e POSTGRES_PASSWORD=test -e POSTGRES_DB=attendvo -p 5433:5432 postgres:16 >nul
  timeout /t 8 >nul
)

echo [2/5] Configuracion local...
if not exist backend\.env (
  > backend\.env echo DATABASE_URL=postgresql://postgres:test@localhost:5433/attendvo
  >> backend\.env echo JWT_SECRET=clave_local_de_prueba_larga_1234567890
  >> backend\.env echo JWT_EXPIRES_IN=7d
  >> backend\.env echo API_KEY=clave_api_local_de_prueba_123456
  >> backend\.env echo PORT=4000
  >> backend\.env echo FRONTEND_URL=http://localhost:3000
)
> frontend\.env.local echo NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
>> frontend\.env.local echo NEXT_PUBLIC_SOCKET_URL=http://localhost:4000

echo [3/5] Instalando y creando tablas (puede tardar unos minutos la primera vez)...
cd backend
call npm install || (pause & exit /b 1)
call npx prisma db push --accept-data-loss || (pause & exit /b 1)
call node prisma/seed.js
cd ..\frontend
call npm install || (pause & exit /b 1)
cd ..

echo [4/5] Encendiendo servidores...
start "ATTENDVO backend" cmd /k "cd /d %~dp0backend && npm run dev"
start "ATTENDVO frontend" cmd /k "cd /d %~dp0frontend && npm run dev"

echo [5/5] Abriendo el navegador...
timeout /t 15 >nul
start http://localhost:3000
echo.
echo Entra con:  admin@beehive.edu.gt   /   Admin2026!
echo Veras "Calendario escolar" en el menu y "Registro masivo" dentro de Asistencias.
echo Para apagar todo, cierra las dos ventanas negras y ejecuta:  docker stop attendvo-test-db
pause
