import numpy as np
import cv2
import blosc
import base64
import zmq
from multiprocessing import Process, Queue, Pipe
from queue import Empty
import logging
from tornado.escape import json_decode
from odin_data.control.ipc_channel import IpcChannel
import matplotlib.pyplot as plt
from datetime import datetime

class HistogramLiveViewProcessor:
    """Process 3D histogram data received over ZMQ and render 2D visualizations."""
    
    def __init__(self, endpoint, dimensions=(80, 80, 1024), colour='bone', energy_range=None, use_log_scaling=False, log_eps=1e-6):
        """Initialize the HistogramLiveDataProcessor.
        
        Args:
            endpoint: ZMQ endpoint string
            dimensions: Tuple of (width, height, energy_bins)
            colour: OpenCV colormap name
            energy_range: Dict with 'min' and 'max' keys for energy bin range
        """
        self.endpoint = endpoint
        self.orig_dims = dimensions
        self.colour = colour
        self.last_valid_image = {}
        self.region = None  # Array of region corners normalised to 0-1
        self.occupancy = -1

        self.num_bins = dimensions[2]

        self.last_update = "never"
        self.frame_count = 0

        self.frames_per_histogram = -1

        self.max_pix_val = 2**32 * self.num_bins

        # Energy bin selection range
        self.energy_range = energy_range or {
            'min': 0,
            'max': self.num_bins - 1
        }
        
        # Value range for clipping and display
        self.value_range = {
            'min': 0.0,
            'max': self.max_pix_val
        }

        # Logarithmic scaling for value-range operations (autoclip and display mapping)
        self.use_log_scaling = bool(use_log_scaling)
        self.histogram_log_scale = True
        self.histogram_y_axis_visible = True
        # Small epsilon added before log to avoid -inf for zeros
        self.log_eps = float(log_eps)

        # Automatic clipping parameters
        self.autoclip = True
        self.autoclip_percent = 95.0

        # Log available colormaps
        available_colormaps = []
        for name in ['AUTUMN', 'BONE', 'JET', 'WINTER', 'RAINBOW', 'OCEAN', 'SUMMER', 
                    'SPRING', 'COOL', 'HSV', 'PINK', 'HOT', 'PARULA', 'MAGMA', 'INFERNO', 
                    'PLASMA', 'VIRIDIS', 'CIVIDIS', 'TWILIGHT', 'TWILIGHT_SHIFTED', 'TURBO']:
            if hasattr(cv2, f'COLORMAP_{name}'):
                available_colormaps.append(name.lower())
        
        logging.debug(f"Available OpenCV colormaps: {available_colormaps}")

        logging.getLogger('matplotlib.font_manager').disabled = True
        logging.getLogger('matplotlib.ticker').setLevel(logging.WARNING)
        logging.getLogger('PIL.PngImagePlugin').disabled=True

        self.colormap_dict = {}
        for name in available_colormaps:
            self.colormap_dict[name] = getattr(cv2, f'COLORMAP_{name.upper()}')
        
        # Setup multiprocessing communication
        self.image_queue = Queue(maxsize=1)
        self.pipe_parent, self.pipe_child = Pipe(duplex=True)
        
        # Start processing in background
        self.process = Process(target=self.process_data, args=(self,))
        self.process.start()

        logging.debug("Initialized HistogramLiveDataProcessor on %s", endpoint)


    @staticmethod
    def process_data(processor):
        """Background process for data handling."""
        # Setup ZMQ connection
        channel = IpcChannel(IpcChannel.CHANNEL_TYPE_SUB, processor.endpoint)
        channel.connect()
        channel.subscribe()
        
        while True:
            # Check for parameter updates
            if processor.pipe_child.poll():
                params = processor.pipe_child.recv()
                for param, value in params.items():
                    setattr(processor, param, value)
                    
            # Check for new data
            if channel.poll(10):
                try:
                    # Empty socket to get latest frame
                    while True:
                        try:
                            msg = channel.socket.recv_multipart(flags=zmq.NOBLOCK)
                        except zmq.Again:
                            break
                    # Process the last received frame
                    processor.process_frame(msg)
                except zmq.Again:
                    continue

    def process_frame(self, msg):
        """Process a single data frame."""
        try:
            header = json_decode(msg[0])
            dtype = header.get('dtype', 'uint32')
            
            # Decompress if needed
            if len(msg[1]) == 80*80*self.orig_dims[-1]*4:
                data = np.frombuffer(msg[1], dtype=dtype)
            else:
                uncompressed = blosc.decompress(msg[1])
                data = np.frombuffer(uncompressed, dtype=dtype)
                
            # Reshape to 3D array
            data_3d = data.reshape(self.orig_dims)
            
            # Sum selected energy bins for 2D display
            summed_data = np.sum(data_3d[:, :, 
                                    self.energy_range['min']:self.energy_range['max'] + 1], 
                            axis=2)
            
            # Clipping and rescaling with log calculations
            if self.autoclip:
                lower_q = (100 - self.autoclip_percent) / 2
                upper_q = 100 - lower_q
                if self.use_log_scaling:
                    # Compute percentiles on log data then convert back to linear values
                    logged = np.log10(summed_data + self.log_eps)
                    low_log = np.percentile(logged, lower_q)
                    high_log = np.percentile(logged, upper_q)
                    self.value_range['min'] = int(10.0 ** low_log)
                    self.value_range['max'] = int(10.0 ** high_log)
                else:
                    # If not log, autoclip is just a percentile
                    # Setting value range means autoclip will persist values when turned off
                    # This serves as a 'baseline' for manual adjustment - autoclip is on by default
                    self.value_range['min'] = np.percentile(summed_data, lower_q)
                    self.value_range['max'] = np.percentile(summed_data, upper_q)
                    # Safety check if values are very close 
                    if self.value_range['max'] - self.value_range['min'] <= 10:
                        self.value_range['max'] += 5

            low = float(self.value_range['min'])
            high = float(self.value_range['max'])
            try:
                self.pipe_child.send({"value_range": self.value_range})
            except:
                logging.warning(f"Could not sent value range through pipe child")

            # Sort high and low to avoid issues
            if high < low:
                low, high = high, low

            if high > low:
                # Clip to range
                clipped = np.clip(summed_data, low, high)

                if self.use_log_scaling:
                    # Map logarithmically to the display range
                    denom = (np.log10(high + self.log_eps) - np.log10(low + self.log_eps))
                    if denom == 0:
                        normalised_data = np.zeros_like(summed_data, dtype=np.uint8)
                    else:
                        scaled = (np.log10(clipped + self.log_eps) - np.log10(low + self.log_eps)) / denom * 65535.0
                        normalised_data = (scaled / 65535.0 * 255.0).astype(np.uint8)
                else:
                    # Linear mapping to the display range
                    scaled = (clipped - low) / (high - low) * 65535.0
                    normalised_data = (scaled / 65535.0 * 255.0).astype(np.uint8)
            else:  # Avoid divide-by-zero if they are the same
                normalised_data = np.zeros_like(summed_data, dtype=np.uint8)

            # Apply colormap to 2D image
            colour_data = cv2.applyColorMap(normalised_data, self.get_colour_map())

            # Encode 2D image
            flags = [cv2.IMWRITE_JPEG_QUALITY, 85]  # Faster JPEG encoding
            encoded_2d, buffer_2d = cv2.imencode('.jpg', colour_data, flags)

            # Get region/full image if no region
            region_data = self.extract_region(data_3d)
            # Histogram also respects energy range
            spectrum = np.sum(
                region_data[:, :, self.energy_range['min']:self.energy_range['max'] + 1],
                axis=(0, 1)
            )
            
            # Create histogram image
            min_e = self.energy_range['min']
            max_e = self.energy_range['max']
            energy_axis = np.arange(min_e, max_e + 1)

            fig, ax = plt.subplots(figsize=(8, 3), dpi=100)
            ax.plot(energy_axis, spectrum, color='blue', linewidth=1)

            ax.set_xlim(min_e, max_e)
            if self.histogram_log_scale:
                ax.set_yscale('log')
            else:
                ax.set_yscale('linear')
                ax.set_ylim(bottom=0)
            ax.yaxis.set_visible(self.histogram_y_axis_visible)
            ax.spines['left'].set_visible(self.histogram_y_axis_visible)
            ax.tick_params(axis='y', labelsize=10)
            ax.tick_params(axis='x', labelsize=12)

            for spine in ['top', 'right']:
                ax.spines[spine].set_visible(False)

            left_margin = 0.07 if self.histogram_y_axis_visible else 0.02
            fig.subplots_adjust(left=left_margin, right=0.98, top=0.95, bottom=0.3)
            
            # Render to image
            fig.canvas.draw()
            histData = np.frombuffer(fig.canvas.renderer.buffer_rgba(), dtype=np.uint8)
            width, height = fig.canvas.get_width_height()
            histData = histData.reshape((height, width, 4))
            histData = cv2.cvtColor(histData, cv2.COLOR_RGBA2BGR)
            plt.close(fig)
            
            # Encode histogram image
            encoded_hist, buffer_hist = cv2.imencode('.jpg', histData, flags)
            if not encoded_2d or not encoded_hist:
                logging.error("Could not encode liveview preview images.")
            
            # Queue both images
            try:
                while True:
                    self.image_queue.get_nowait()
            except Empty:
                pass
            self.image_queue.put({
                'counts': np.array(buffer_2d).tobytes(),
                'histogram': np.array(buffer_hist).tobytes()
            })
            self.frame_count += 1
            # Last update: now
            self.last_update = datetime.now().strftime('%H:%M:%S')
            self.pipe_child.send({
                "last_update": self.last_update,
                "frame_count": self.frame_count
            })

            # Calculate occupancy
            if self.frames_per_histogram > 0:
                total_counts = np.sum(
                    region_data[
                        :,
                        :,
                        self.energy_range['min']:self.energy_range['max']+1
                    ]
                )
                # Occupany = 100(Sum(xmax,xmin) Sum(ymax,ymin) Sum(emax,emin) Count(x,y,e)) / (frames-per-hist*xRange*yRange)
                self.occupancy = (
                    100.0 * total_counts
                    / (self.frames_per_histogram * region_data.shape[0] * region_data.shape[1])
                )
                # Send occupancy back
                try:
                    self.pipe_child.send({"occupancy": self.occupancy})
                except:
                    logging.warning(f"Could not sent occupancy through pipe child")

        except Exception as e:
            logging.error(f"Error processing frame: {str(e)}")

    def get_colour_map(self):
        """Get OpenCV colormap from string name."""
        colour_name = self.colour.lower()
        if colour_name in self.colormap_dict:
            return self.colormap_dict[colour_name]
        logging.warning(f"Colormap '{self.colour}' not found, falling back to bone")
        return cv2.COLORMAP_BONE
    
    def extract_region(self, data_3d):
        """Return a spatial ROI of the 3d dataset based on the given region.
        :return data: shape is (roi_x, roi_y, energy_bins)
        """
        # Default to full image
        if self.region is None:
            return data_3d
        
        x_norm, y_norm = self.region
        x_min_n, x_max_n = x_norm
        y_min_n, y_max_n = y_norm
        x_size, y_size, _ = data_3d.shape  # e.g. 80x80x1024

        x_min = int(np.floor(x_min_n * x_size))
        x_max = int(np.ceil(x_max_n * x_size))
        y_min = int(np.floor(y_min_n * y_size))
        y_max = int(np.ceil(y_max_n * y_size))

        # Ensure it's within array bounds
        x_min = max(0, min(x_min, x_size - 1))
        x_max = max(1, min(x_max, x_size))
        y_min = max(0, min(y_min, y_size - 1))
        y_max = max(1, min(y_max, y_size))

        return data_3d[x_min:x_max, y_min:y_max, :]


    def get_image(self):
        """Get latest processed image and histograms if available."""
        try:
            data = self.image_queue.get_nowait()
            self.last_valid_image = data
        except Empty:
            pass
        return self.last_valid_image

    def set_value_range(self, min_val, max_val):
        """Set the value range for clipping and display."""
        self.value_range['min'] = float(min_val)
        self.value_range['max'] = float(max_val)

    def update_params(self, params):
        """Update processing parameters through pipe."""
        self.pipe_parent.send(params)
