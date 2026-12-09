#include "Display.h"
#include "config.h"
#include "pins.h"
#include <Wire.h>
#include <LiquidCrystal_I2C.h>

static LiquidCrystal_I2C lcd(LCD_I2C_ADDR, 20, 4);
static String cache[4];
static bool ok = false;

// Cambia letras con tilde/enye por ASCII (la pantalla no las dibuja bien) y recorta a 20 columnas.
String Display::fit(String s) {
  static const char* map[][2] = {
    {"\xC3\xA1","a"},{"\xC3\xA9","e"},{"\xC3\xAD","i"},{"\xC3\xB3","o"},{"\xC3\xBA","u"},{"\xC3\xB1","n"},{"\xC3\xBC","u"},
    {"\xC3\x81","A"},{"\xC3\x89","E"},{"\xC3\x8D","I"},{"\xC3\x93","O"},{"\xC3\x9A","U"},{"\xC3\x91","N"},{"\xC3\x9C","U"}};
  for (auto& m : map) s.replace(m[0], m[1]);
  String out;
  for (size_t i = 0; i < s.length(); i++) { char c = s[i]; out += (c >= 32 && c < 127) ? c : '?'; }
  out.trim();
  if (out.length() > 20) out = out.substring(0, 20);
  return out;
}

static String centered(String s) {
  s = Display::fit(s);
  int pad = (20 - (int)s.length()) / 2;
  String line;
  for (int i = 0; i < pad; i++) line += ' ';
  line += s;
  while (line.length() < 20) line += ' ';
  return line;
}

bool Display::begin() {
  Wire.begin(I2C_SDA, I2C_SCL);
  Wire.setClock(I2C_FREQ_HZ);
  Wire.beginTransmission(LCD_I2C_ADDR);
  ok = (Wire.endTransmission() == 0);
  Serial.printf("[LCD] Direccion: 0x%02X %s\n", LCD_I2C_ADDR, ok ? "OK" : "NO RESPONDE");
  if (!ok) return false;
  lcd.init();
  lcd.backlight();
  lcd.clear();
  for (auto& c : cache) c = "";
  return true;
}

void Display::show(const String& l0, const String& l1, const String& l2, const String& l3) {
  if (!ok) return;
  const String* in[4] = {&l0, &l1, &l2, &l3};
  for (int r = 0; r < 4; r++) {
    String line = centered(*in[r]);
    if (line == cache[r]) continue;   // sin cambios: no se reescribe (evita parpadeo)
    lcd.setCursor(0, r);
    lcd.print(line);
    cache[r] = line;
  }
}
