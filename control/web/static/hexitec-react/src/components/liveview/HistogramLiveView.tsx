import { EndpointButton, EndpointInput, EndpointCheckbox, EndpointSelect, TitleCard, useAdapterEndpoint, type ParamNode, EndpointRangeInput } from '@dssg/odin-react';
import { Col, Container, Form, Row } from 'react-bootstrap';
import { useEffect, useState } from 'react';
import { AppOverlayTrigger } from '../../tooltipcontext';
import FloatingLabel from 'react-bootstrap/FloatingLabel';
import type { AcquisitionTypes } from '../../EndpointTypes';
import { tooltips } from '../../tooltips';
import { checkNull, floatingLabelStyle } from '../../utils';
import { MinMaxInput } from '../MinMaxInput';
import { ClickableImage } from './ClickableImage';
import { RegionSelectionInput } from './RegionSelection';

export interface HistogramRegion extends ParamNode {
  x: [number, number];
  y: [number, number];
  width: number;
  height: number;
}

// Derived from processor.py
export interface HistogramData extends ParamNode {
  counts: number[];
  bins: number[];
  mean: number;
  std: number;
  min: number;
  max: number;
  region: HistogramRegion;
}

interface LiveViewTypes extends ParamNode {
    histview: {
      [detectorName: string]: {
        endpoint: string;
        image: {
          colour: string;
          energy_range: [number, number];
          frames_per_histogram: number;
          last_update: string;
          num_bins: number;
          region: [[number, number],[number, number]] | [];
          scale: number;
          value_range: [number, number];
          occupancy_percent: number;
          occupancy_threshold: number;
          autoclip: boolean;
          autoclip_percent: number;
          histogram_log_scale: boolean;
          histogram_y_axis_visible: boolean;
        };
      }
    };
    _image: {
      [detectorName: string]: {
        image: undefined;
        histogram: undefined;
      }
    };
}

interface HistogramLiveViewProps {
  endpoint_url: string;
  name: string;
}

export function HistogramLiveView({ endpoint_url, name }: HistogramLiveViewProps) {

  const liveViewEndPoint = useAdapterEndpoint<LiveViewTypes>('liveview', endpoint_url, 1000);
  const acquisitionEndpoint = useAdapterEndpoint<AcquisitionTypes>('acquisition', endpoint_url, 2000);

  // const histogramViewEndpoint = useAdapterEndpoint<HistogramEndpointTypes>(`liveview/_image/${name}/histograms`, endpoint_url, 1000);
  const liveViewData = liveViewEndPoint?.data?.histview?.[name];
  const imgPath = `histview/${name}/image`;

  // This appears as the ranges stuck together so it needs formatting into (x - y)
  const energyRange = `(0 - ${(liveViewData?.image?.['num_bins'] ?? 1024) -1})`;

  const liveViewMetadata = liveViewEndPoint?.metadata;
  const colour_metadata = liveViewMetadata?.histview?.[name]?.image?.colour;

  const lastUpdate = liveViewData?.image?.last_update;
  const isPreviewing = acquisitionEndpoint.data?.state?.preview?.toggle ?? false;
  const singleFramePreview = acquisitionEndpoint.data?.state?.preview?.single_frame ?? false;
  const previewStartTime = acquisitionEndpoint.data?.state?.preview?.start_time;
  const [currentTime, setCurrentTime] = useState(() => Date.now());

  useEffect(() => {
    if (!isPreviewing || previewStartTime == null) return;

    const updateTime = () => setCurrentTime(Date.now());
    updateTime();
    const intervalId = window.setInterval(updateTime, 1000);
    return () => window.clearInterval(intervalId);
  }, [isPreviewing, previewStartTime]);

  const previewElapsedSeconds = previewStartTime == null
    ? 0
    : Math.max(0, Math.floor(currentTime / 1000 - previewStartTime));
  const previewElapsedDuration = `${String(Math.floor(previewElapsedSeconds / 60)).padStart(2, '0')}:${String(previewElapsedSeconds % 60).padStart(2, '0')} minutes`;

  // function to send histogram region selection
  const handleHistSelection = (coords: [[number, number], [number, number]] | null) => {
    if (!coords) {
      return { energy_range: [] };
    };

    // y-axis is maximised so can be ignored
    const [imageXMin, imageXMax] = coords[0];
    const yAxisVisible = liveViewData?.image?.histogram_y_axis_visible ?? true;
    // Keep these margins in sync with the histogram figure's subplot margins.
    const plotLeft = yAxisVisible ? 0.07 : 0.02;
    const plotRight = 0.02;
    const imageToPlotX = (x: number) =>
      Math.max(0, Math.min(1, (x - plotLeft) / (1 - plotLeft - plotRight)));
    const xMinNorm = imageToPlotX(imageXMin);
    const xMaxNorm = imageToPlotX(imageXMax);
    const numBins = liveViewData?.image['num_bins'];

    if (!numBins) return undefined;

      // Get current range so selection works within existing range instead of overriding it
      const currentRange = liveViewData?.image?.energy_range;
      const currentMin = currentRange?.[0] ?? 0;
      const currentMax = currentRange?.[1] ?? numBins -1; // Default is full range 0-(num_bins-1)

      const currentWidth = currentMax - currentMin +1;

      let binMin = Math.floor(currentMin + xMinNorm * currentWidth); // min + (0->1)*(max-min)
      let binMax = Math.floor(currentMin + xMaxNorm * currentWidth) // this is always in prev range

      // Clamp to valid range
      binMin = Math.max(0, Math.min(binMin, numBins - 1));
      binMax = Math.max(0, Math.min(binMax, numBins - 1));

      // Ensure correct ordering
      if (binMin > binMax) {
        [binMin, binMax] = [binMax, binMin];
      }
      return { energy_range: [binMin, binMax] };
  };

  const getOccupancyStyle = (
    value?: number,
    threshold?: number
  ) => {
    if (value == null || threshold == null ) return floatingLabelStyle;

    // Other styles will be based off of floatingLabelStyle but with different colours
    if (value >= threshold) {
      return {
        border: '1px solid #992732',
        backgroundColor: '#f8d7da',
        borderRadius: '0.375rem'
      }; // exceeds threshold: red
    }

    if (value >= 0.8*threshold) {
      return {
        border: '1px solid #dfb600',
        backgroundColor: '#f8f5d7',
        borderRadius: '0.375rem'
      }; // top 20% of threshold: warning yellow
    }

    return floatingLabelStyle; // default blue
  }

  const renderDisplayControls = (vertical: boolean) => (
    <Row className={`g-3 mt-3 align-items-start ${vertical ? 'd-none d-xxl-flex flex-column' : 'd-xxl-none'}`}>
      <AppOverlayTrigger placement="top" overlay={tooltips.liveview.autoclip}>
        <Col xs={12} md={vertical ? 12 : 4}>
          <div className="mb-2">
            <h3 className="h6 fw-bold mb-1">Autoclip</h3>
          </div>
          <FloatingLabel label="Autoclip %">
            <EndpointInput endpoint={liveViewEndPoint} fullpath={`${imgPath}/autoclip_percent`} />
          </FloatingLabel>
          <EndpointButton
            endpoint={liveViewEndPoint}
            fullpath={`${imgPath}/autoclip`}
            value={liveViewData?.image?.autoclip ? false : true}
            variant={liveViewData?.image?.autoclip ? 'danger' : 'primary'}
            className="w-100 mt-2"
          >
            {liveViewData?.image?.autoclip ? 'Disable autoclip' : 'Enable autoclip'}
          </EndpointButton>
        </Col>
      </AppOverlayTrigger>
      <AppOverlayTrigger placement="top" overlay={tooltips.liveview.value_range}>
        <Col xs={12} md={vertical ? 12 : 5}>
          <MinMaxInput
            label="Value Range"
            endpoint={liveViewEndPoint}
            fullpath={`${imgPath}/value_range`}
            disabled={liveViewData?.image?.autoclip}
            value={liveViewData?.image?.value_range ?? [0, 1000]}
          />
          <Row className="g-2 mt-1">
            <Col xs={6}>
              <EndpointButton
                endpoint={liveViewEndPoint}
                fullpath={`${imgPath}/value_range`}
                value={[]}
                variant='outline-primary'
                className="w-100"
                disabled={liveViewData?.image?.autoclip}
              >
                Reset Value Range
              </EndpointButton>
            </Col>
            <Col xs={6} className="d-flex align-items-center">
              <EndpointCheckbox
                endpoint={liveViewEndPoint}
                fullpath={`${imgPath}/use_log_scaling`}
                label="Use Log Scaling"
              />
            </Col>
          </Row>
        </Col>
      </AppOverlayTrigger>
      <Col xs={12} md={vertical ? 12 : 3}>
        <div className="mb-2">
          <h3 className="h6 fw-bold mb-1">Colourmap</h3>
        </div>
        <FloatingLabel label="Colourmap">
          <EndpointSelect endpoint={liveViewEndPoint} fullpath={`${imgPath}/colour`}>
            {(colour_metadata?.allowed_values || ['?']).map((effect: string, index: number) => (
              <option key={index} value={effect}>
                {effect}
              </option>
            ))}
          </EndpointSelect>
        </FloatingLabel>
      </Col>
    </Row>
  );

  return (
    <TitleCard title={
      <Row>
        <Col xs={2}>
          <EndpointButton
            className="h-100"
            endpoint={acquisitionEndpoint}
            fullpath="state/preview/toggle"
            value={isPreviewing ? false : true}
            variant={isPreviewing ? 'danger' : 'primary'}
            disabled={acquisitionEndpoint.data?.state?.acquisition?.toggle}
            >
              {singleFramePreview && isPreviewing ? 'Cancel preview frame' : singleFramePreview ? 'Get Preview Frame' : isPreviewing ? 'Disable preview' : 'Enable preview'}
          </EndpointButton>
        </Col>
        <Col xs={2} className="d-flex align-items-center">
          <EndpointCheckbox
            type="switch"
            endpoint={acquisitionEndpoint}
            fullpath="state/preview/single_frame"
            label="Single-frame Preview"
            disabled={isPreviewing}
          />
        </Col>
        <Col xs={6}>
          <EndpointRangeInput
            endpoint={acquisitionEndpoint}
            title="Preview frames per histogram"
            fullpath="state/preview/frames_per_hist"
            ranges={{ "x1": 1, "x1,000": 1_000, "x1,000,000": 1_000_000, "x1,000,000,000": 1_000_000_000 }}
            defaultRange="x1"
            min={1}
            max={2 ** 32 - 1}
            step={1}
          />
        </Col>
        {isPreviewing && previewStartTime != null && (
          <Col xs={2} className="d-flex align-items-center text-muted small">
            Preview started {previewElapsedDuration} ago
          </Col>
        )}
      </Row>
    }>
      <Container fluid>
        <Row className="mb-3 align-items-center">
          <Col className="text-end">
            <div className="d-flex justify-content-end">
              <span className={`text-muted `}>
                Last update: {lastUpdate ?? ''}
              </span>
            </div>
          </Col>
        </Row>

        {/* Histograms and controls */}
        <Row className="g-3">
          <Col xs={12} md={6} xxl={4}>
            <div className="mb-2">
              <h3 className="h6 fw-bold mb-1 mt-xxl-4">3D Histogram</h3>
            </div>
            <div style={{ position: 'relative', width: '100%', maxWidth: 'min(100%, 100vh)', margin: '0 auto' }}>
              <div
                style={{
                  position: 'absolute',
                  left: -20,
                  top: 0,
                  bottom: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  fontSize: '1rem',
                  color: 'rgba(0,0,0,0.75)',
                  pointerEvents: 'none'
                }}>
                <span>80</span>
                <span>0</span>
              </div>
              <ClickableImage
                endpoint={liveViewEndPoint}
                imgPath={`_image/${name}/counts`}
                coordsPath={`histview/${name}/image/`}
                coordsParam={'region'}
                region={liveViewData?.image?.region ?? null}
              />
            </div>
            <Row>
              <Col xs={12} className="text-end">
                <label className="text-muted">80</label>
              </Col>
            </Row>
          </Col>
          <Col xs={12} md={6} xxl={4}>
            <div className="mb-2">
              <h3 className="h6 fw-bold mb-1 mt-xxl-4">2D Histogram</h3>
            </div>
            <ClickableImage
              endpoint={liveViewEndPoint}
              imgPath={`_image/${name}/histogram`}
              coordsPath={imgPath}
              onSelection={handleHistSelection}
              maximiseAxis={'y'}
              rectOutlineColour='black'
              rectRgbaProperties='rgba(50,50,50,0.05)'
              rectDisappears={true}
            />
            <Row className="mt-3">
              <AppOverlayTrigger placement="bottom-end" overlay={tooltips.liveview.energybin_range}>
                <Col>
                  <MinMaxInput
                    label={`Manual Energy Bin Range ${energyRange}`}
                    endpoint={liveViewEndPoint}
                    fullpath={`${imgPath}/energy_range`}
                    value={liveViewData?.image?.energy_range || [0, 0]}
                  />
                </Col>
              </AppOverlayTrigger>
                <Col xs="auto" className="d-flex align-items-end mb-2">
                  <EndpointButton
                    endpoint={liveViewEndPoint}
                    fullpath={`${imgPath}/energy_range`}
                    value={[]}
                    variant='outline-primary'
                  >
                    Reset Energy Range
                  </EndpointButton>
                </Col>
            </Row>
            <Row className="mt-3">
              <Col xs={6}>
                <EndpointCheckbox
                  endpoint={liveViewEndPoint}
                  fullpath={`${imgPath}/histogram_log_scale`}
                  label="Log Y-axis"
                />
              </Col>
              <Col xs={6}>
                <EndpointCheckbox
                  endpoint={liveViewEndPoint}
                  fullpath={`${imgPath}/histogram_y_axis_visible`}
                  label="Show Y-axis"
                />
              </Col>
            </Row>
            <AppOverlayTrigger placement="top" overlay={tooltips.liveview.region_selection}>
              <Row className="mt-3">
                <Col>
                  <RegionSelectionInput
                    imageHeight={80}
                    imageWidth={80}
                    value={liveViewData?.image?.region || undefined}
                    endpoint={liveViewEndPoint}
                    fullpath={`${imgPath}/region`}
                  />
                </Col>
              </Row>
            </AppOverlayTrigger>
            <Row className="mt-3">
              <Col>
                <FloatingLabel label="Occupancy %">
                  <Form.Control
                    value={checkNull(liveViewData?.image?.occupancy_percent ?? 0)}
                    disabled
                    style={getOccupancyStyle(
                      liveViewData?.image?.occupancy_percent,
                      liveViewData?.image?.occupancy_threshold
                    )}
                  />
                </FloatingLabel>
              </Col>
            </Row>
          </Col>
          <Col xs={12} xxl={4} className="d-none d-xxl-flex flex-column">
            {renderDisplayControls(true)}
          </Col>
        </Row>
        {renderDisplayControls(false)}
      </Container>
    </TitleCard>

  );
}
