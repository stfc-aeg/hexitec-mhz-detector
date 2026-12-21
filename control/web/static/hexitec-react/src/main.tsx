import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { OdinErrorContext } from '@dssg/odin-react';
import { SystemMonitorOverlay } from './components/admonitor/MonitorOverlay.tsx'
import StartupFailureOverlay from './components/acquisition/StartupFailureOverlay.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OdinErrorContext>
        <SystemMonitorOverlay />
        <StartupFailureOverlay />
        <App/>
    </OdinErrorContext>
  </StrictMode>,
)