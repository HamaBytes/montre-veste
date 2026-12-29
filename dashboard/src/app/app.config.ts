import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideMqtt } from 'ngx-mqtt';
import { routes } from './app.routes';
import { BROKER_LOGIN, BROKER_URL } from './core/config';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    provideMqtt({
      url: BROKER_URL,
      ...BROKER_LOGIN,
      reconnectPeriod: 2000,
      connectTimeout: 5000,
    }),
  ],
};
