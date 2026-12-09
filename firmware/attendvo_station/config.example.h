// ATTENDVO estacion RFID - CONFIGURACION DE EJEMPLO
// Copia este archivo como "config.h" (misma carpeta) y completa los valores de ESTA estacion.
// config.h esta en .gitignore: NO lo subas al repositorio (contiene WiFi y credencial).
#pragma once

// ---- Identidad de la estacion (distinta en cada una de las 3) ----
#define STATION_ID        "estacion-1"        // debe coincidir con el id del lector creado en la web (max 30 caracteres)
#define STATION_KEY       "PEGA_AQUI_LA_CLAVE_DE_ESTA_ESTACION"  // la entrega la web al generar la credencial (Lectores)
#define FIRMWARE_VERSION  "1.0.0"

// ---- WiFi ----
#define WIFI_SSID         "NOMBRE_DE_LA_RED"
#define WIFI_PASSWORD     "CONTRASENA_DE_LA_RED"

// ---- Servidor (HTTPS) ----
#define API_HOST          "tu-backend.onrender.com"   // sin https:// ni barra final
#define API_PORT          443
#define API_BASE_PATH     "/api/v1"

// ---- Certificado raiz del servidor (validacion TLS) ----
// Pega el certificado RAIZ de la cadena de tu servidor (ver README, seccion TLS).
static const char ROOT_CA[] PROGMEM = R"EOF_CA(
-----BEGIN CERTIFICATE-----
PEGA_AQUI_EL_CERTIFICADO_RAIZ
-----END CERTIFICATE-----
)EOF_CA";
// SOLO para pruebas de banco: 1 desactiva la validacion del certificado. NUNCA dejarlo en 1 en produccion.
#define TLS_INSECURE_TEST 0

// ---- Zona horaria: Guatemala es UTC-6 todo el ano (sin horario de verano) ----
#define GMT_OFFSET_SEC    (-6 * 3600)

// ---- Pantalla y buzzer ----
#define LCD_I2C_ADDR      0x27
#define SHOW_STUDENT_NAME 1        // 0 = nunca mostrar nombres en la pantalla
#define BUZZER_ACTIVE_HIGH 1       // 1 = suena con HIGH; 0 = modulo activo en LOW
