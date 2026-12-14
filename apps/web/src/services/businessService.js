import { api } from './api.js';

export const businessService = {
  getHours: () => api.get('/business/hours'),
  getContactInfo: () => api.get('/business/contact-info'),
  getTravelSettings: () => api.get('/business/travel-settings'),
  getServiceArea: () => api.get('/business/service-area'),
  getServices: () => api.get('/business/services'),
};
