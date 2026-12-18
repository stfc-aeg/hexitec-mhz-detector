import { EndpointButton, EndpointCheckbox, EndpointInput, EndpointSelect, TitleCard, EndpointRangeInput, useAdapterEndpoint } from '@dssg/odin-react';
import { useEffect, useState } from 'react';
import { ButtonGroup, Card, Col, Container, FloatingLabel, Form, ProgressBar, Row } from 'react-bootstrap';
import { AppOverlayTrigger } from '../../tooltipcontext';
import type { AcquisitionTypes, ReadoutTypes } from '../../EndpointTypes.js';
import { tooltips } from '../../tooltips.js';
import AcquisitionSummary from './AcquisitionSummary.js';

interface AcquisitionProps {
  endpoint_url: string;
}

const minimumFramesPerTimeframe: { [key: string]: number } = {
  histogram_128: 350,
  histogram_256: 700,
  histogram_512: 1400,
  histogram_1024: 2800,
  histogram_2048: 5600,
  histogram_4096: 11200
};

function Acquisition({ endpoint_url }: AcquisitionProps) {

  const acquisitionEndpoint = useAdapterEndpoint<AcquisitionTypes>('acquisition', endpoint_url, 250);
  const readoutEndpoint = useAdapterEndpoint<ReadoutTypes>('readout', endpoint_url, 10000);

  const acquisitionData = acquisitionEndpoint?.data;
  const isAcquiring = acquisitionData?.state?.acquisition?.toggle;
  const acquisitionStartTime = acquisitionData?.state?.acquisition?.start_time;
  const [currentTime, setCurrentTime] = useState(() => Date.now());

  const [triggerModeValue, setTriggerModeValue] = useState(acquisitionEndpoint.data?.config?.trigger?.device ?? 'software');
  const [adTriggerModeValue, setAdTriggerModeValue] = useState(acquisitionEndpoint.data?.config?.trigger?.trigger_mode ?? 'burst mode');

  useEffect(() => {
    const intervalId = window.setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => window.clearInterval(intervalId);
  }, []);

  // These values need to populate correctly to indicate the actual state of the system
  // As radio and states, they require a little more work to ensure they are in sync
  // The initial poll might be undefined and then updated on next render, this does not always work
  useEffect(() => {
    const device = acquisitionData?.config?.trigger?.device;
    const triggerMode = acquisitionData?.config?.trigger?.trigger_mode;

    if (device !== undefined) {
      setTriggerModeValue(device);
    }
    if (triggerMode !== undefined) {
      setAdTriggerModeValue(triggerMode);
    }
  }, [
    acquisitionData?.config?.trigger?.device,
    acquisitionData?.config?.trigger?.trigger_mode
  ]);

  const formatDisplayNumber = (value: unknown) => {
    if (value === null || value === undefined || value === '') {
      return '-';
    }

    const numericValue = Number(value);
    return Number.isFinite(numericValue) ? numericValue.toLocaleString() : String(value);
  };

  const estimatedDataRate = acquisitionData?.config?.estimated_data_rate ?? 0;
  const rateTooHigh = estimatedDataRate > 12.5;
  const hardwareAvailable = acquisitionData?.config?.trigger?.is_hardware_available ?? false;
  const framesPerTimeframe = acquisitionData?.config?.trigger?.frames_per_timeframe;
  const minimumFrames = minimumFramesPerTimeframe[acquisitionData?.config?.bin_mode ?? ''];
  const framesPerTimeframeTooLow = typeof framesPerTimeframe === 'number'
    && minimumFrames !== undefined
    && framesPerTimeframe < minimumFrames;

  const acquisitionMetadata = acquisitionEndpoint?.metadata;
  const binmode_metadata = acquisitionMetadata?.config?.bin_mode;
  const triggerPolarityOptions = readoutEndpoint.metadata?.trigger?.polarity;

  // Progress
  const isFreerun = acquisitionData?.state?.acquisition?.freerun ?? false;
  const elapsedSeconds = acquisitionStartTime == null
    ? 0
    : Math.max(0, Math.floor(currentTime / 1000 - acquisitionStartTime));
  const elapsedTime = `${Math.floor(elapsedSeconds / 60)}:${String(elapsedSeconds % 60).padStart(2, '0')}`;
  // Progress - timeframes
  const timeframesWritten = acquisitionData?.state?.acquisition?.progress_task?.timeframes_written ?? 0;
  const acquisitionTimeframeProgress = acquisitionData?.state?.acquisition?.progress_task?.timeframe_progress;
  const acquisitionTimeframeProgressLabel = acquisitionTimeframeProgress?.toString() + '% histograms written';
  // Progress - frames
  const frameCount = acquisitionData?.state?.acquisition?.progress_task?.frame_count ?? 0;
  const acquisitionFrameProgress = acquisitionData?.state?.acquisition?.progress_task?.frame_progress ?? 0;
  const acquisitionFrameProgressLabel = acquisitionFrameProgress.toString() + '% frames collected'; 

  const multiple_file_mode = acquisitionEndpoint?.data?.config?.trigger?.multiple_files?.enable;

  const acquisitionButtonDisabled = rateTooHigh && !isAcquiring;
  const acquisitionButtonVariant = isAcquiring ? 'danger' : rateTooHigh ? 'danger' : 'primary';
  const triggerModeRadios = [
    { name: 'Hardware', value: 'hardware' },
    { name: 'Software', value: 'software' }
  ];
  const adTriggerModeRadios = [
    { name: 'Burst',  value: 'burst mode', tooltip: tooltips.acquisition.burst_mode },
    { name: 'Step scan', value: 'step scan', tooltip: tooltips.acquisition.step_scan },
    { name: 'Continuous', value: 'continuous mode', tooltip: tooltips.acquisition.continuous_mode }
  ];
  const updateTriggerModeValue = ({ selectedValue }: { selectedValue: string }) => {
    setTriggerModeValue(selectedValue);
  };

  const updateAdTriggerModeValue = ({ selectedValue }: { selectedValue: string }) => {
    setAdTriggerModeValue(selectedValue);
  };

  // need to map histogram bin modes to numbers
  // labels are in form histogram_X where X is number of bins, but we only want '<number> bins' for dropdown
  const binModeOptions: { [key: string]: string } = {
    'histogram_128': '128 bins',
    'histogram_256': '256 bins',
    'histogram_512': '512 bins',
    'histogram_1024': '1024 bins',
    'histogram_2048': '2048 bins',
    'histogram_4096': '4096 bins'
  };

  return (
    
    <Container>
      <Row>
        {/* Trigger Settings */}
        <Col md={6} className="mt-3"> 
          <TitleCard title={<strong>Trigger Settings</strong>}>
            <Row>
              <Col>
                <FloatingLabel
                  label="Bin Mode">
                  <EndpointSelect
                    endpoint={acquisitionEndpoint}
                    fullpath="config/bin_mode"
                    disabled={isAcquiring}>
                      {(binmode_metadata?.allowed_values ?? ['?']).map(
                        (selection, index) => (
                          <option value={selection} key={index}>{binModeOptions[selection] || selection}</option>
                        )
                      )}
                  </EndpointSelect>
                </FloatingLabel>
              </Col>
            </Row>
            <Row className="mt-3">
              <ButtonGroup>
                {triggerModeRadios.map((radio, idx) => {
                  const hardwareUnavailable = radio.value === 'hardware' && !hardwareAvailable;
                  let overlay = tooltips.acquisition.software;
                  if (radio.value === 'hardware') {
                    overlay = hardwareUnavailable
                      ? tooltips.acquisition.hardware_unavailable
                      : tooltips.acquisition.hardware;
                  }

                  const button = (
                    <EndpointButton
                      endpoint={acquisitionEndpoint}
                      fullpath="config/trigger/device"
                      value={radio.value}
                      post_method={updateTriggerModeValue}
                      post_args={{ selectedValue: radio.value }}
                      className='equal-width-buttongroup'
                      id={`radio-${idx}`}
                      type="button"
                      variant='outline-primary'
                      active={triggerModeValue === radio.value}
                      aria-pressed={triggerModeValue === radio.value}
                      disabled={hardwareUnavailable}
                      style={!hardwareAvailable
                        ? { flex: '1 1 0%', pointerEvents: hardwareUnavailable ? 'none' : undefined }
                        : undefined}
                    >
                      {radio.name}
                    </EndpointButton>
                  );

                  return (
                    <AppOverlayTrigger
                      key={`triggerRadios-${idx}`}
                      placement="top"
                      overlay={overlay}
                    >
                      {hardwareUnavailable
                        ? <span className="btn-group" style={{ flex: '1 1 0%' }} tabIndex={0}>{button}</span>
                        : button}
                    </AppOverlayTrigger>
                  );
                })}
              </ButtonGroup>
            </Row>
            <Row>
              <ButtonGroup className="mt-3">
                {adTriggerModeRadios.map((radio, idx) => (
                  <AppOverlayTrigger key={`adTriggerRadios-${idx}`} placement="top" overlay={radio.tooltip}>
                    <EndpointButton
                      endpoint={acquisitionEndpoint}
                      fullpath="config/trigger/trigger_mode"
                      value={radio.value}
                      post_method={updateAdTriggerModeValue}
                      post_args={{ selectedValue: radio.value }}
                      className='equal-width-buttongroup'
                      id={`ad-trigger-radio-${idx}`}
                      type="button"
                      variant='outline-secondary'
                      active={adTriggerModeValue === radio.value}
                      aria-pressed={adTriggerModeValue === radio.value}
                      disabled={!hardwareAvailable || triggerModeValue==='software'}
                    >
                      {radio.name}
                    </EndpointButton>
                  </AppOverlayTrigger>
                ))}
              </ButtonGroup>
            </Row>
            <Row className="mt-3">
              <Col>
                <Row>
                  <Col>
                    <EndpointCheckbox
                      type="switch"
                      endpoint={acquisitionEndpoint}
                      fullpath={"state/acquisition/freerun"}
                      label={(
                        <AppOverlayTrigger placement="top" overlay={tooltips.acquisition.endless_acquisition}>
                          <span>Endless Acquisition</span>
                        </AppOverlayTrigger>
                      )}
                    />
                  </Col>
                  <Col>
                    <EndpointCheckbox
                      type="switch"
                      endpoint={acquisitionEndpoint}
                      fullpath={"config/trigger/multiple_files/enable"}
                      label={(
                        <AppOverlayTrigger placement="top" overlay={tooltips.acquisition.multiple_file_acquisition}>
                          <span>Multiple-file Acquisition</span>
                        </AppOverlayTrigger>
                      )}
                    />
                  </Col>
                </Row>
                <Row>
                  <Col>
                    <FloatingLabel label={multiple_file_mode ? "Histograms per file" : "Histograms to write"}>
                      <EndpointInput
                        endpoint={acquisitionEndpoint} fullpath="config/trigger/number_of_timeframes"
                        disabled={(!multiple_file_mode && acquisitionEndpoint?.data?.state?.acquisition?.freerun)}
                      />
                    </FloatingLabel>
                  </Col>
                  <Col>
                    <FloatingLabel label="Number of files">
                      <EndpointInput
                        endpoint={acquisitionEndpoint}
                        fullpath="config/trigger/multiple_files/number_of_files"
                        disabled={!(multiple_file_mode) || acquisitionEndpoint?.data?.state?.acquisition?.freerun}
                      />
                    </FloatingLabel>
                  </Col>
                </Row>
                <Row className="mt-2">
                  <Col>
                    <AppOverlayTrigger
                      placement="top" overlay={tooltips.acquisition.low_frames_per_timeframe}
                      trigger={framesPerTimeframeTooLow ? undefined : []}
                    >
                      <div className={framesPerTimeframeTooLow ? 'border border-2 border-warning' : undefined}>
                        <EndpointRangeInput
                          endpoint={acquisitionEndpoint}
                          title="Frames per histogram"
                          fullpath="config/trigger/frames_per_timeframe"
                          ranges={{ "x1": 1, "x1,000": 1_000, "x1,000,000": 1_000_000, "x1,000,000,000": 1_000_000_000 }}
                          defaultRange="x1"
                          min={1}
                          max={2 ** 32 - 1}
                          step={1}
                          disabled={isAcquiring || (triggerModeValue === 'hardware' && adTriggerModeValue === 'continuous mode')}
                        />
                      </div>
                    </AppOverlayTrigger>
                  </Col>
                </Row>
                <Row>
                  <Col>
                    <FloatingLabel label="Histograms per trigger" className="mt-2">
                      <EndpointInput
                        endpoint={acquisitionEndpoint} fullpath="config/trigger/timeframes_per_trigger"
                        type="number"
                        disabled={triggerModeValue==='software' || !(adTriggerModeValue==='burst mode')}
                      />
                    </FloatingLabel>
                  </Col>
                </Row>
                <Row>
                  <Col>
                    <FloatingLabel label="Trigger edge polarity" className="mt-2">
                      <EndpointSelect
                        endpoint={readoutEndpoint}
                        fullpath="trigger/polarity"
                        disabled={isAcquiring || triggerModeValue==='software'}>
                          {(triggerPolarityOptions?.allowed_values ?? ['?']).map(
                            (selection, index) => (
                              <option value={selection} key={index}>{selection}</option>
                            )
                          )}
                      </EndpointSelect>
                    </FloatingLabel>
                  </Col>
                </Row>
              </Col>
            </Row>
            <AcquisitionSummary acquisitionEndpoint={acquisitionEndpoint} />
          </TitleCard>
        </Col>

        {/* Acquisition Management */}
        <Col md={6}>
          <Card className="mt-3">
            <Card.Header><strong>Acquisition</strong></Card.Header>
            <Card.Body>
              {/* File Name */}
              <Row>
                <Col>
                  <AppOverlayTrigger placement="bottom" overlay={tooltips.acquisition.filename}>
                    <FloatingLabel 
                      label="File Name (without .h5 extension)">
                        <EndpointInput
                          endpoint={acquisitionEndpoint} fullpath="state/acquisition/file_name"
                        />
                    </FloatingLabel>
                  </AppOverlayTrigger>
                </Col>
              </Row>
              <Row className="mt-2">
                <Col>
                  <EndpointCheckbox
                    endpoint={acquisitionEndpoint} fullpath="state/acquisition/add_timestamp"
                    label="Add timestamp to file name"
                  />
                </Col>
              </Row>

              {/* (File Path) */}
              <Row className="mt-3">
                <Col>
                  <FloatingLabel 
                    label="File Path">
                      <EndpointInput
                        endpoint={acquisitionEndpoint} fullpath="state/acquisition/file_path"
                      />
                  </FloatingLabel>
                </Col>
              </Row>
              <Row className="mt-3">
                <Col>
                  <Form.Label>Acquisition Progress</Form.Label>
                  <ProgressBar
                    now={isFreerun ? 100: acquisitionData?.state?.acquisition?.progress_task?.frame_progress ?? 0}
                    label={isFreerun ? `${formatDisplayNumber(frameCount)} frames collected` : acquisitionFrameProgressLabel}
                    variant={!isFreerun && acquisitionFrameProgress === 100 ? 'success' : undefined}
                    striped={isFreerun && isAcquiring}
                    animated={isFreerun && isAcquiring}
                    style={{ height: '1.75rem', fontSize: '1rem' }}
                  />
                  <ProgressBar
                    className="mt-2"
                    now={isFreerun ? 100 : acquisitionTimeframeProgress ?? 0}
                    label={isFreerun ? `${formatDisplayNumber(timeframesWritten)} histograms written` : acquisitionTimeframeProgressLabel}
                    variant={!isFreerun && acquisitionTimeframeProgress === 100 ? 'success' : undefined}
                    striped={isFreerun && isAcquiring}
                    animated={isFreerun && isAcquiring}
                    style={{ height: '1.75rem', fontSize: '1rem' }}
                  />
                </Col>
              </Row>
              <Row className="mt-3">
                <Col>
                  <EndpointButton
                    endpoint={acquisitionEndpoint}
                    fullpath="state/acquisition/toggle"
                    variant={acquisitionButtonVariant}
                    value={acquisitionData?.state?.acquisition?.toggle ? false : true}
                    className="w-100"
                    disabled={acquisitionButtonDisabled}
                  >
                    {acquisitionData?.state?.acquisition?.toggle ? 'Stop acquisition' : 'Start acquisition'}
                  </EndpointButton>
                  {isAcquiring && acquisitionStartTime != null && (
                    <div className="text-muted mt-2" role="status">
                      Started {elapsedTime} minutes ago
                    </div>
                  )}
                  {rateTooHigh && (
                    <div className="text-danger mt-2">
                      Estimated data rate ({acquisitionData?.config?.estimated_data_rate} GB/s) exceeds network capacity (12.5 GB/s). Increase frames per histogram or reduce the bin count (bin mode).
                    </div>
                  )}
                </Col>
              </Row>
            </Card.Body>
          </Card>
        </Col>
      </Row>
    </Container>
  );
}

export default Acquisition;