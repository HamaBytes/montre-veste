import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    title: 'Live · Smartwatch',
    loadComponent: () => import('./pages/live').then((m) => m.Live),
  },
  {
    path: 'history',
    title: 'History · Smartwatch',
    loadComponent: () => import('./pages/history').then((m) => m.HistoryPage),
  },
  {
    path: 'falls/:id',
    title: 'Fall · Smartwatch',
    loadComponent: () => import('./pages/fall').then((m) => m.FallPage),
  },
  {
    path: 'alerts',
    title: 'Alerts · Smartwatch',
    loadComponent: () => import('./pages/alerts').then((m) => m.Alerts),
  },
  {
    path: 'control',
    title: 'Control · Smartwatch',
    loadComponent: () => import('./pages/control').then((m) => m.Control),
  },
  { path: '**', redirectTo: '' },
];
