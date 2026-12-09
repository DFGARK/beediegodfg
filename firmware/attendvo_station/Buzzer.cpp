#include "Buzzer.h"
#include "config.h"
#include "pins.h"

struct Step { uint16_t onMs, offMs; };
static const Step* seq = nullptr;
static uint8_t seqLen = 0, idx = 0;
static bool on = false;
static uint32_t t0 = 0;

static void drive(bool v) { digitalWrite(BUZZER_PIN, (v == (bool)BUZZER_ACTIVE_HIGH) ? HIGH : LOW); }

void Buzzer::begin() { pinMode(BUZZER_PIN, OUTPUT); drive(false); }

static void play(const Step* s, uint8_t n) { seq = s; seqLen = n; idx = 0; on = true; t0 = millis(); drive(true); }

void Buzzer::update() {
  if (!seq) return;
  uint32_t now = millis();
  if (on) {
    if (now - t0 >= seq[idx].onMs) { drive(false); on = false; t0 = now; if (seq[idx].offMs == 0 && idx + 1 >= seqLen) seq = nullptr; }
  } else if (now - t0 >= seq[idx].offMs) {
    if (++idx >= seqLen) { seq = nullptr; return; }
    on = true; t0 = now; drive(true);
  }
}

static const Step P_2SHORT[] = {{80, 80}, {80, 0}};
static const Step P_1SHORT[] = {{80, 0}};
static const Step P_LATE[]   = {{80, 80}, {300, 0}};
static const Step P_3SHORT[] = {{70, 70}, {70, 70}, {70, 0}};
static const Step P_LONG[]  = {{700, 0}};
static const Step P_SLOW[]  = {{200, 250}, {200, 0}};
static const Step P_LINK[]  = {{60, 80}, {120, 80}, {220, 0}};

void Buzzer::startup()      { play(P_2SHORT, 2); }
void Buzzer::ok()           { play(P_2SHORT, 2); }
void Buzzer::duplicate()    { play(P_1SHORT, 1); }
void Buzzer::late()         { play(P_LATE, 2); }
void Buzzer::unknown()      { play(P_3SHORT, 3); }
void Buzzer::error()        { play(P_LONG, 1); }
void Buzzer::offlineSaved() { play(P_SLOW, 2); }
void Buzzer::linked()       { play(P_LINK, 3); }
