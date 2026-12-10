import type { RealWeatherData } from '../../sim/weather/realWeather';
import raw from './daegu.json';

/** 대구 ASOS 시간 자료 + LDPS 예보 (npm run weather:build 로 만든다). 출처·라이선스는 source 필드 참고. */
export const DAEGU_WEATHER = raw as unknown as RealWeatherData;
