import { useAdapterEndpoint, type ParamNode } from '@dssg/odin-react';
import { Alert, Modal } from 'react-bootstrap';

interface AcquisitionStartupStatus extends ParamNode {
  startup_error: string;
}

function StartupFailureOverlay() {
  const endpoint = useAdapterEndpoint<AcquisitionStartupStatus>(
    'acquisition',
    import.meta.env.VITE_ENDPOINT_URL,
    1000
  );
  const startupError = endpoint.data?.startup_error;

  return (
    <Modal
      show={Boolean(startupError)}
      backdrop="static"
      centered
      keyboard={false}
      aria-labelledby="startup-failure-title"
    >
      <Modal.Header>
        <Modal.Title id="startup-failure-title">Detector control startup failed</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Alert variant="danger" className="mb-0">
          {startupError}
        </Alert>
      </Modal.Body>
    </Modal>
  );
}

export default StartupFailureOverlay;
