#include "Rfid.h"
#include "pins.h"
#include <SPI.h>
#include <Adafruit_PN532.h>

static Adafruit_PN532 nfc(PN532_SS);   // SPI de hardware (igual que la prueba fisica exitosa)
static Rfid::State st = Rfid::NOT_STARTED;
static uint32_t fw = 0, errors = 0;

static Rfid::State init1() {
  pinMode(PN532_SS, OUTPUT);
  digitalWrite(PN532_SS, HIGH);
  SPI.begin(PN532_SCK, PN532_MISO, PN532_MOSI, PN532_SS);
  delay(500);
  nfc.begin();
  delay(500);
  fw = nfc.getFirmwareVersion();
  if (!fw) { Serial.println("[RFID] PN532 no detectado"); return Rfid::NOT_FOUND; }
  Serial.printf("[RFID] Respuesta HEX: 0x%08X  Chip: 0x%02X  Firmware: %u.%u\n", fw, (fw >> 24) & 0xFF, (fw >> 16) & 0xFF, (fw >> 8) & 0xFF);
  delay(300);
  bool sam = nfc.SAMConfig();
  delay(300);
  bool retries = nfc.setPassiveActivationRetries(0x02);
  Serial.println(sam ? "[RFID] SAMConfig OK" : "[RFID] SAMConfig ERROR");
  Serial.println(retries ? "[RFID] Reintentos OK" : "[RFID] Reintentos ERROR");
  return sam ? Rfid::READY : Rfid::SAM_ERROR;
}

Rfid::State Rfid::begin() {
  for (int i = 1; i <= 3; i++) {
    st = init1();
    if (st == READY) break;
    Serial.printf("[RFID] intento %d/3 fallido\n", i);
    delay(300);
  }
  return st;
}
Rfid::State Rfid::state() { return st; }
uint32_t Rfid::firmware() { return fw; }
uint32_t Rfid::errorCount() { return errors; }

// UID -> HEX en mayusculas, con ceros iniciales (cada byte = 2 digitos). Soporta 4, 7 o 10 bytes.
String Rfid::poll(uint16_t timeoutMs) {
  if (st != READY) return "";
  uint8_t uid[10]; uint8_t len = 0;
  if (!nfc.readPassiveTargetID(PN532_MIFARE_ISO14443A, uid, &len, timeoutMs)) return "";
  if (len != 4 && len != 7 && len != 10) { errors++; return ""; }
  String s;
  char b[3];
  for (uint8_t i = 0; i < len; i++) { snprintf(b, sizeof(b), "%02X", uid[i]); s += b; }
  return s;
}

bool Rfid::healthCheck() {
  if (nfc.getFirmwareVersion()) return true;
  errors++;
  Serial.println("[RFID] El PN532 no responde, reiniciando...");
  st = Rfid::NOT_STARTED;
  return begin() == Rfid::READY;
}
