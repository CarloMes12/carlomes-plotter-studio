/*
 Carlo.Mes Plotter Studio — protocollo USB v3, Arduino UNO R3.
 Librerie: Servo, EEPROM, Adafruit NeoPixel.
 Il sito decide i percorsi; Arduino esegue un comando alla volta in PASSI.
 Area utile del sito: 200 x 280 mm (guide 250 x 350 mm). Nessuna corsa in mm nel firmware.
 IMPORTANTE: collaudare direzioni, finecorsa e servo senza penna e con
 possibilità di togliere la potenza motori. I limiti software non sono
 un arresto di emergenza hardware. Non lasciare la macchina incustodita.
*/
#include <Arduino.h>
#include <Servo.h>
#include <EEPROM.h>
#include <Adafruit_NeoPixel.h>
#include <math.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

// Stessi pin del precedente progetto CNC Shield V3.
const byte STEP_X=2, STEP_Y=3, DIR_X=5, DIR_Y=6, ENABLE_PIN=8;
const byte LIMIT_X=9, LIMIT_Y=10, SERVO_PIN=11, LED_PIN=A5;
const byte SERVO_UP=0, SERVO_DOWN=90; // Modificare qui, non dal sito.
const uint16_t LED_COUNT=50;
const unsigned long HOME_US=1800, DRAW_US=1050, TRAVEL_US=750;
const long MAX_CAL=60000L, MAX_TEST_DELTA=1000L;
const unsigned long HOST_TIMEOUT=8000UL;

struct Config {
  uint32_t magic;
  long maxX,maxY;
  byte invX,invY;
  uint16_t crc;
};
Config cfg={0x434D5334UL,0,0,0,0,0};
long posX=0,posY=0;
bool homed=false,halted=false,penDown=false,host=false,busy=false;
unsigned long lastHost=0,doneAt=0,lastLed=0;
byte ledMode=0; // 0 rosso, 1 arancio, 2 giallo, 3 verde
Servo pen;
Adafruit_NeoPixel leds(LED_COUNT,LED_PIN,NEO_GRB+NEO_KHZ800);
char line[72]; byte used=0; bool overflow=false;

// Parametri primitivi: evita i problemi di prototipi automatici dell'IDE.
uint16_t checksumConfig(uint32_t m,long x,long y,byte a,byte b){
  return (uint16_t)(m^(m>>16)^x^(x>>16)^y^(y>>16)^((uint16_t)a<<8)^b^0x482B);
}
void saveConfig(){
  cfg.crc=checksumConfig(cfg.magic,cfg.maxX,cfg.maxY,cfg.invX,cfg.invY);
  EEPROM.put(0,cfg);
}
void loadConfig(){
  Config c; EEPROM.get(0,c);
  if(c.magic==0x434D5334UL && c.maxX>=0 && c.maxX<=MAX_CAL &&
     c.maxY>=0 && c.maxY<=MAX_CAL && c.invX<=1 && c.invY<=1 &&
     c.crc==checksumConfig(c.magic,c.maxX,c.maxY,c.invX,c.invY)) cfg=c;
}
void enableMotors(bool on){digitalWrite(ENABLE_PIN,on?LOW:HIGH);}
void reply(const __FlashStringHelper* s){Serial.println(s);}
void seen(){host=true;lastHost=millis();if(ledMode==0)ledMode=1;}
void stopMotion(){
  halted=true; homed=false; enableMotors(false);
  if(pen.attached())pen.write(SERVO_UP);
  penDown=false; ledMode=host?1:0;
}
void ledTick(){
  unsigned long now=millis();
  if(host && now-lastHost>HOST_TIMEOUT){host=false;stopMotion();}
  if(ledMode==3 && now-doneAt>=30000UL)ledMode=host?1:0;
  if(now-lastLed<40UL)return;
  lastLed=now;
  float phase=(now%3000UL)/3000.0f;
  float k=0.07f+0.28f*(0.5f-0.5f*cosf(6.2831853f*phase));
  byte r=0,g=0;
  if(ledMode==0)r=255;
  if(ledMode==1){r=255;g=90;}
  if(ledMode==2){r=255;g=210;}
  if(ledMode==3)g=255;
  uint32_t c=leds.Color((byte)(r*k),(byte)(g*k),0);
  for(uint16_t i=0;i<LED_COUNT;i++)leds.setPixelColor(i,c);
  leds.show();
}
// Durante un movimento accettiamo solo heartbeat (~) e arresto (!).
bool service(){
  while(Serial.available()){
    char ch=Serial.read();
    if(ch=='~')seen();
    else if(ch=='!'){stopMotion();return false;}
    else {stopMotion();return false;}
  }
  ledTick();return !halted && host;
}
bool waitSafe(unsigned long ms){
  unsigned long start=millis();
  while(millis()-start<ms){if(!service())return false;delay(2);}
  return true;
}
bool servoTo(bool down){
  pen.write(down?SERVO_DOWN:SERVO_UP);
  if(!pen.attached())pen.attach(SERVO_PIN);
  penDown=down;return waitSafe(280);
}
bool triggered(byte axis){return digitalRead(axis==0?LIMIT_X:LIMIT_Y)==LOW;}
void direction(byte axis,bool positive){
  digitalWrite(axis==0?DIR_X:DIR_Y,(positive ^ (axis==0?cfg.invX:cfg.invY))?HIGH:LOW);
  delayMicroseconds(5);
}
void pulse(byte pin){digitalWrite(pin,HIGH);delayMicroseconds(5);digitalWrite(pin,LOW);}
// Homing: ricerca, distacco e seconda ricerca lenta. Zero al rilascio
// del microswitch dopo la seconda ricerca, per non mantenere il contatto premuto.
bool homeAxis(byte axis){
  byte pin=axis==0?STEP_X:STEP_Y;
  direction(axis,false);
  long count=0;
  while(!triggered(axis) && count++<MAX_CAL){if(!service())return false;pulse(pin);delayMicroseconds(HOME_US);}
  if(!triggered(axis))return false;
  direction(axis,true);count=0;
  while(triggered(axis)&&count++<500){if(!service())return false;pulse(pin);delayMicroseconds(HOME_US);}
  if(triggered(axis))return false;
  for(byte i=0;i<20;i++){if(!service())return false;pulse(pin);delayMicroseconds(HOME_US);}
  direction(axis,false);count=0;
  while(!triggered(axis)&&count++<600){if(!service())return false;pulse(pin);delayMicroseconds(2500);}
  if(!triggered(axis))return false;
  direction(axis,true);count=0;
  while(triggered(axis)&&count++<500){if(!service())return false;pulse(pin);delayMicroseconds(2500);}
  if(triggered(axis))return false;
  // Margine minimo contro rimbalzi e riattivazione; parte della definizione di zero.
  for(byte i=0;i<5;i++){if(!service())return false;pulse(pin);delayMicroseconds(2500);}
  return !triggered(axis);
}
bool moveTo(long tx,long ty,unsigned long period){
  long dx=labs(tx-posX),dy=labs(ty-posY),n=max(dx,dy);
  if(!n)return true;
  bool px=tx>posX,py=ty>posY;
  direction(0,px);direction(1,py);enableMotors(true);
  long ex=0,ey=0;
  for(long i=0;i<n;i++){
    if(!service())return false;
    // Un contatto inatteso durante movimento invalida la posizione.
    if(triggered(0)||triggered(1)){stopMotion();return false;}
    ex+=dx;ey+=dy;
    if(ex>=n){pulse(STEP_X);posX+=px?1:-1;ex-=n;}
    if(ey>=n){pulse(STEP_Y);posY+=py?1:-1;ey-=n;}
    unsigned long ramp=period;
    long edge=min(i,n-1-i);
    if(edge<80)ramp=period+(unsigned long)(80-edge)*15UL;
    delayMicroseconds(ramp);
  }
  return true;
}
void configLine(){
  Serial.print(F("CFG "));Serial.print(cfg.maxX);Serial.print(' ');
  Serial.print(cfg.maxY);Serial.print(' ');Serial.print(cfg.invX);Serial.print(' ');Serial.println(cfg.invY);
}
void statusLine(){
  Serial.print(F("POS "));Serial.print(posX);Serial.print(' ');Serial.print(posY);
  Serial.print(' ');Serial.print(homed?1:0);Serial.print(' ');
  Serial.print(triggered(0)?1:0);Serial.print(' ');Serial.println(triggered(1)?1:0);
}
void fail(const __FlashStringHelper* s){stopMotion();reply(s);}
void process(char* s){
  seen();
  if(!strcmp(s,"HELLO")){reply(F("CARLOMES_V3"));configLine();statusLine();reply(F("ok"));return;}
  if(!strcmp(s,"STATUS")){configLine();statusLine();reply(F("ok"));return;}
  if(!strcmp(s,"STOP")){stopMotion();statusLine();reply(F("ok"));return;}
  if(!strcmp(s,"LED IDLE")){ledMode=1;reply(F("ok"));return;}
  if(!strcmp(s,"LED RUN")){ledMode=2;reply(F("ok"));return;}
  if(!strcmp(s,"LED DONE")){ledMode=3;doneAt=millis();reply(F("ok"));return;}
  char axis=0,extra=0; long v=0,a=0,b=0; int speed=0;
  if(sscanf(s,"DIR %c %ld %c",&axis,&v,&extra)==2){
    if((axis!='X'&&axis!='Y')||(v!=0&&v!=1)){reply(F("ERR DIR"));return;}
    if(axis=='X'&&cfg.invX!=v){cfg.invX=v;cfg.maxX=0;}
    if(axis=='Y'&&cfg.invY!=v){cfg.invY=v;cfg.maxY=0;}
    saveConfig();stopMotion();configLine();statusLine();reply(F("ok"));return;
  }
  if(!strcmp(s,"HOME")){
    halted=false;homed=false;enableMotors(true);
    if(!servoTo(false)||!homeAxis(0)||!homeAxis(1)){fail(F("ERR HOME: controlla finecorsa e verso"));return;}
    posX=posY=0;homed=true;statusLine();reply(F("ok"));return;
  }
  if(!homed||halted){reply(F("ERR NO_HOME"));return;}
  if(!strcmp(s,"UP")||!strcmp(s,"DOWN")){
    bool down=s[0]=='D';
    if(down&&(cfg.maxX<100||cfg.maxY<100)){reply(F("ERR CALIBRA"));return;}
    if(servoTo(down))reply(F("ok"));else fail(F("ERR STOP"));return;
  }
  // Test in passi assoluti, max 1000 passi per volta, sempre con penna alta.
  // Non c'è finecorsa all'estremità opposta: l'operatore deve osservare ogni test.
  if(sscanf(s,"TEST %c %ld %c",&axis,&v,&extra)==2){
    if((axis!='X'&&axis!='Y')||v<0||v>MAX_CAL){reply(F("ERR TEST"));return;}
    long old=axis=='X'?posX:posY;
    if(labs(v-old)>MAX_TEST_DELTA){reply(F("ERR MAX 1000 PASSI PER PROVA"));return;}
    if(!servoTo(false)||!moveTo(axis=='X'?v:posX,axis=='Y'?v:posY,HOME_US)){fail(F("ERR STOP"));return;}
    statusLine();reply(F("ok"));return;
  }
  // Salva esclusivamente la posizione fisicamente raggiunta.
  if(sscanf(s,"CAL %c %ld %c",&axis,&v,&extra)==2){
    if((axis!='X'&&axis!='Y')||v<100||v>MAX_CAL||v!=(axis=='X'?posX:posY)||penDown){reply(F("ERR CAL: raggiungi la posizione"));return;}
    if(axis=='X')cfg.maxX=v;else cfg.maxY=v;
    saveConfig();configLine();reply(F("ok"));return;
  }
  // MOVE X Y velocità: posizioni intere, assolute, non millimetri.
  if(sscanf(s,"MOVE %ld %ld %d %c",&a,&b,&speed,&extra)==3){
    if(cfg.maxX<100||cfg.maxY<100||a<0||b<0||a>cfg.maxX||b>cfg.maxY||(speed!=0&&speed!=1)){
      reply(F("ERR LIMIT/CALIBRA"));return;
    }
    if(!moveTo(a,b,speed?DRAW_US:TRAVEL_US)){fail(F("ERR STOP/FINECORSA"));return;}
    statusLine();reply(F("ok"));return;
  }
  reply(F("ERR COMANDO"));
}
void setup(){
  pinMode(ENABLE_PIN,OUTPUT);enableMotors(false);
  pinMode(STEP_X,OUTPUT);pinMode(STEP_Y,OUTPUT);pinMode(DIR_X,OUTPUT);pinMode(DIR_Y,OUTPUT);
  pinMode(LIMIT_X,INPUT_PULLUP);pinMode(LIMIT_Y,INPUT_PULLUP);
  loadConfig();leds.begin();leds.clear();leds.show();
  Serial.begin(115200);reply(F("CARLOMES_V3 READY"));
}
void loop(){
  ledTick();
  while(Serial.available()){
    char c=Serial.read();
    if(c=='~'){seen();continue;}
    if(c=='!'){stopMotion();used=0;overflow=false;reply(F("ERR STOP"));continue;}
    if(c=='\r')continue;
    if(c=='\n'){
      if(overflow)reply(F("ERR LINEA"));
      else if(used){line[used]=0;used=0;process(line);}
      used=0;overflow=false;continue;
    }
    if(used<sizeof(line)-1&&!overflow)line[used++]=c;
    else overflow=true;
  }
}
