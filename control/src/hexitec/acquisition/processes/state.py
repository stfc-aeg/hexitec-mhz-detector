"""A class to manage the state of the acquisition process, such as previewing, acquisition, and similar functions."""
from odin_control.adapters.parameter_tree import ParameterTree, ParameterTreeError
import logging
from hexitec.util.iac import iac_set, icc_get, icc_set
from odin_data.control.ipc_message import IpcMessage
import time
from datetime import datetime

from tornado.concurrent import run_on_executor
from tornado.ioloop import IOLoop
from concurrent import futures

class State():

    executor = futures.ThreadPoolExecutor(max_workers=1)

    def __init__(self, adapters, munir_subsystem, AcquisitionError, default_filepath, default_filename):
        self.munir_subsystem = munir_subsystem

        self.munir = adapters["munir"].controller
        self.munir_odindata_controller = self.munir.munir_managers[self.munir_subsystem].odin_data_instances[0]  # Only anticipate one odin data instance for now
        self.histogrammer = adapters["histogram"].controller
        self.readout = adapters["readout"].controller
        self.liveview = adapters["liveview"].controller
        self.proxy = adapters["proxy"]

        self.AcquisitionError = AcquisitionError

        # Are we in 'preview' mode - i.e. liveview without data capture
        self.is_previewing = False
        self.preview_start_time = None
        self.was_previewing = False
        self.preview_frames_per_hist = 1000000
        self.is_acquiring = False
        self.acquisition_start_time = None
        self.acquisition_start_generation = 0

        self.freerun = False

        self.timeframe_target = 1
        self.acquisition_progress_task_enable = False
        self.acquisition_progress_generation = 0
        self.acquisition_progress_task_interval = 0.25
        self.acquisition_timeframe_progress = 0.0
        self.timeframes_written = 0

        self.acquisition_frame_progress = 0.0
        self.acquisition_frame_count = 0
        self.total_acquisition_frame_target = 1

        self.enable_single_frame_preview = False
        self.single_frame_preview_progress_enable = False
        self.single_frame_preview_frame_count = 0
        self.single_frame_preview_generation = 0

        # File settings (as convenience functions for munir)
        self.file_name = default_filename
        self.file_path = default_filepath
        self.file_timestamp = False
        self.loki_reboot_in_progress = False
        self.loki_reboot_error = ""

        self.tree = ParameterTree({
            'reboot': {
                'readout_reboot': (None, self.reboot_readout_processor),
                'loki_reboot': (None, self.reboot_loki_asic),
                'loki_reboot_in_progress': (lambda: self.loki_reboot_in_progress, None),
                'loki_reboot_error': (lambda: self.loki_reboot_error, None),
            },
            'preview': {
                'toggle': (lambda: self.is_previewing, self.toggle_preview),
                'start_time': (lambda: self.preview_start_time, None),
                'frames_per_hist': (lambda: self.preview_frames_per_hist, self.set_preview_frames_per_hist),
                'single_frame': (lambda: self.enable_single_frame_preview, self.toggle_single_frame_preview)
            },
            'acquisition': {
                'toggle': (lambda: self.is_acquiring, self.toggle_acquisition),
                'start_time': (lambda: self.acquisition_start_time, None),
                'freerun': (lambda: self.freerun, self.toggle_freerun),
                'progress_task': {
                    'interval': (lambda: self.acquisition_progress_task_interval, self.set_progress_task_interval),
                    'timeframe_progress': (lambda: self.acquisition_timeframe_progress, None),
                    'timeframes_written': (lambda: self.timeframes_written, None),
                    'frame_progress': (lambda: self.acquisition_frame_progress, None),
                    'frame_count': (lambda: self.acquisition_frame_count, None)
                },
                'file_name': (lambda: self.file_name, self.set_file_name),
                'file_path': (lambda: self.file_path, self.set_file_path),
                'add_timestamp': (lambda: self.file_timestamp, self.toggle_file_timestamp)
            }
        })

    def _ensure_reboot_allowed(self):
        if self.is_acquiring or self.is_previewing:
            raise self.AcquisitionError("Cannot reboot hardware during acquisition or preview.")
        if self.loki_reboot_in_progress:
            raise self.AcquisitionError("Cannot reboot hardware while LOKI is reinitializing.")

    def reboot_readout_processor(self, reboot: bool):
        """Reset the ReadoutProcessor through its status parameter tree."""
        if not reboot:
            return

        self._ensure_reboot_allowed()
        try:
            icc_set(self.readout, "status", {"reset": True})
        except Exception as error:
            raise self.AcquisitionError(f"ReadoutProcessor reset failed: {error}") from error

    def reboot_loki_asic(self, reboot: bool):
        """Request ASIC reinitialization without blocking the acquisition API request."""
        if not reboot:
            return

        self._ensure_reboot_allowed()
        self.loki_reboot_error = ""
        self.loki_reboot_in_progress = True
        self._reboot_loki_asic()

    @run_on_executor
    def _reboot_loki_asic(self):
        try:
            iac_set(self.proxy, "loki/application/system_state", {"ENABLE_STATE": "ASIC_DONE"})
        except Exception as error:
            logging.exception("LOKI ASIC reinitialization failed")
            self.loki_reboot_error = str(error)
        finally:
            self.loki_reboot_in_progress = False

    def set_file_name(self, filename: str):
        """Set the name of the file to be saved through munir arguments.
        :param filename: string representing the name of the file
        """
        icc_set(self.munir, f"subsystems/{self.munir_subsystem}/args/file_name", filename)
        self.file_name = filename

    def set_file_path(self, filepath: str):
        """Set the path that the file is to be saved to through munir arguments.
        :param filepath: string representing the filepath
        """
        icc_set(self.munir, f"subsystems/{self.munir_subsystem}/args/file_path", filepath)
        self.file_path = filepath

    def toggle_file_timestamp(self, enable: bool):
        """Set the file timestamp toggle to True or False.
        This adds a timestamp to the name of the file at time of acquisition start.
        The format is: _YYYY-MM-DD_HH-MM-SS (ISO 8601)
        :param enable: boolean representing the state of the toggle
        """
        self.file_timestamp = bool(enable)

    def set_progress_task_interval(self, time: float):
        """Set the acquisition progress task update rate."""
        self.acquisition_progress_task_interval = time

    def _register_configuration(self, configuration):
        """Get a reference to the configuration class."""
        self.configuration = configuration

    def toggle_freerun(self, toggle):
        """Enable or disable 'freerun' acquisition: acquisition runs until stopped manually."""
        self.freerun = bool(toggle)

    def toggle_preview(self, toggle):
        if self.is_acquiring and toggle:
            logging.warning("Cannot enable preview mode while acquiring. Please stop acquisition first.")
            return

        if toggle:
            self._start_preview()
        else:
            self._stop_preview()

    def toggle_single_frame_preview(self, enable):
        """Enable or disable single-frame-preview mode. Disabled is normal start/stop preview mode.
        :param enable: boolean for enable (true) or disable (false).
        """
        self.enable_single_frame_preview = bool(enable)

    def _start_preview(self):
        """Starts 'preview mode', which runs the histogrammer through software and saves no data."""
        target = 1 if self.enable_single_frame_preview else 0
        # hist_target = 1 if self.enable_single_frame_preview else -1
        preview_generation = None

        if self.enable_single_frame_preview:
            self.single_frame_preview_generation += 1
            preview_generation = self.single_frame_preview_generation
            self.single_frame_preview_frame_count = icc_get(
                self.liveview, "histview/mhz/image/frame_count"
            )

        icc_set(self.munir, f'subsystems/{self.munir_subsystem}/args/num_frames', target)
        self.munir_odindata_controller.create_acquisition(self.file_name, self.file_path, target)
        icc_set(self.munir, f"subsystems/{self.munir_subsystem}", {"start_lv_frames": True})

        icc_set(self.liveview, "histview/mhz/image/frames_per_histogram", self.preview_frames_per_hist)

        icc_set(self.histogrammer, "acquisition/mode", "software")
        icc_set(self.histogrammer, "acquisition/num_histograms", target)
        icc_set(self.histogrammer, "acquisition/frames_per_histogram", self.preview_frames_per_hist)
        icc_set(self.histogrammer, "acquisition/run", True)

        self.is_previewing = True
        self.preview_start_time = time.time()

        # Function to wait for the frame to be written, then stop the preview
        if self.enable_single_frame_preview:
            self.single_frame_preview_progress_enable = True
            self._stop_single_frame_preview(
                preview_generation, self.single_frame_preview_frame_count
            )

    def _stop_preview(self, expected_generation=None):
        """Stops the preview mode, returning the system to an idle state."""
        if expected_generation is not None and expected_generation != self.single_frame_preview_generation:
            return

        self.single_frame_preview_progress_enable = False
        icc_set(self.histogrammer, "acquisition/run", False)
        # Reset settings
        icc_set(self.liveview, "histview/mhz/image/frames_per_histogram", -1)
        icc_set(self.histogrammer, "acquisition/frames_per_histogram", self.configuration.frames_per_timeframe)
        icc_set(self.histogrammer, "acquisition/num_histograms", self.configuration.number_of_timeframes)
        icc_set(self.munir, f"subsystems/{self.munir_subsystem}", {"stop_execute": True})
        self.single_frame_preview_generation += 1
        self.is_previewing = False
        self.preview_start_time = None

    def set_preview_frames_per_hist(self, frames):
        """Set the number of frames per histogram for preview mode.
        The setting is applied immediately only while previewing. When previewing starts this
        value is used."""
        self.preview_frames_per_hist = int(frames)
        if self.is_previewing:
            icc_set(self.histogrammer, "acquisition/frames_per_histogram", self.preview_frames_per_hist)

    def toggle_acquisition(self, value):
        """Start or stop an acquisition.
        :param value: boolean: if True, start. If False, stop
        """
        if self.is_previewing:
            logging.warning("Disabling preview mode to start acquisition.")
            self.toggle_preview(False)

        if value:
            self._start_acquisition()
        else:
            self._stop_acquisition()

    def _start_acquisition(self):
        """Start an acquisition, attempt configuration, and begin the progress task."""
        # First, check if acquisition can work with data rate
        data_rate = self.configuration.calculate_estimated_data_rate()
        if data_rate >= 12.5:
            raise self.AcquisitionError(
                f"Estimated data rate of {data_rate:.2f} GB/s exceeds 100 Gb/s Ethernet limit. Please increase frames per histogram or reduce number of bins."
                )
            return

        if self.freerun:
            timeframe_target = 0
        else:
            timeframe_target = self.configuration.number_of_timeframes * self.configuration.number_of_files

        try:
            if self.configuration.device == "hardware":
                icc_set(self.readout, "trigger/enable", True)
                icc_set(self.histogrammer, "acquisition/mode", self.configuration.device)
                icc_set(self.readout, "status/counter_resets/time_frame_counter_rst", True)
                icc_set(self.readout, "status/counter_resets/time_frame_counter_rst", False)
            else:
                icc_set(self.histogrammer, "acquisition/mode", self.configuration.device)

            # Timestamp
            if self.file_timestamp:
                filename = self.file_name
                stamp = datetime.now().strftime('%Y-%m-%d_%H-%M-%S')
                filename = filename + "_" + stamp
                icc_set(self.munir, f"subsystems/{self.munir_subsystem}/args/file_name", filename)

            # For liveview occupancy
            icc_set(self.liveview, "histview/mhz/image/frames_per_histogram", self.configuration.frames_per_timeframe)

            if self.freerun and not self.configuration.enable_multiple_files:
                frames_per_block = 1_000_000_000
            else:
                frames_per_block = self.configuration.number_of_timeframes
            file_writer_config = {
                "hdf": {
                    "process": {
                        "frames_per_block":frames_per_block,
                        "blocks_per_file": 1,
                    }
                }
            }
            response = self.munir_odindata_controller.set_config(file_writer_config)
            if response.get("msg_type") != IpcMessage.ACK:
                raise self.AcquisitionError(f"Could not configure HDF file splitting: {response}")

            # Targets
            icc_set(self.histogrammer, "acquisition/num_histograms", timeframe_target)
            icc_set(self.munir, f"subsystems/{self.munir_subsystem}/args/num_frames", timeframe_target)

            # Start listening for data
            icc_set(self.munir, "execute", {self.munir_subsystem: True})
            icc_set(self.histogrammer, "acquisition/run", True)

            initial_frame_count = icc_get(self.readout, "status/frame_number")
            total_frame_target = self.configuration.frames_per_timeframe * timeframe_target

            self.timeframe_target = timeframe_target
            self.initial_frame_count = initial_frame_count
            self.total_acquisition_frame_target = total_frame_target
            self.acquisition_timeframe_progress = 0
            self.acquisition_frame_progress = 0
            self.acquisition_start_time = time.time()
            self.acquisition_progress_generation += 1
            generation = self.acquisition_progress_generation
            self.acquisition_progress_task_enable = True
            self.is_acquiring = True
            self.acquisition_progress_task(generation)
        except Exception:
            self._clear_acquisition_state()
            self._best_effort_stop_acquisition()
            raise

    def _stop_acquisition(self):
        """Stop an acquisition that is in progress or done."""
        self._clear_acquisition_state()

        # Back to software for the purpose of previewing
        icc_set(self.readout, "trigger/enable", False)
        icc_set(self.readout, "status/counter_resets/time_frame_counter_rst", True)
        icc_set(self.readout, "status/counter_resets/time_frame_counter_rst", False)

        icc_set(self.liveview, "histview/mhz/image/frames_per_histogram", -1)

        icc_set(self.histogrammer, "acquisition/run", False)
        icc_set(self.munir, f"subsystems/{self.munir_subsystem}/stop_execute", False)

        if self.was_previewing:
            self.toggle_preview(True)

    def _clear_acquisition_state(self):
        """Clear the acquisition state variables."""
        self.acquisition_progress_generation += 1
        self.acquisition_progress_task_enable = False
        self.is_acquiring = False
        self.acquisition_start_time = None

    def _best_effort_stop_acquisition(self):
        commands = (
            (self.readout, "trigger/enable", False),
            (self.readout, "status/counter_resets/time_frame_counter_rst", True),
            (self.readout, "status/counter_resets/time_frame_counter_rst", False),
            (self.liveview, "histview/mhz/image/frames_per_histogram", -1),
            (self.histogrammer, "acquisition/run", False),
            (self.munir, f"subsystems/{self.munir_subsystem}/stop_execute", False),
        )
        for adapter, path, value in commands:
            try:
                icc_set(adapter, path, value)
            except Exception:
                logging.exception("Failed acquisition cleanup command for %s", path)

    @run_on_executor
    def acquisition_progress_task(self, generation):
        try:
            while (
                self.acquisition_progress_task_enable
                and generation == self.acquisition_progress_generation
            ):
                # Frame count progress
                frame_count = icc_get(self.readout, "status/frame_number")
                self.acquisition_frame_count = frame_count - self.initial_frame_count
                if self.timeframe_target > 0:
                    self.acquisition_frame_progress = min(round((self.acquisition_frame_count / self.total_acquisition_frame_target) * 100, 2), 100)
                else:
                    self.acquisition_frame_progress = 0

                # Timeframe progress
                munir_status = icc_get(self.munir, f"subsystems/{self.munir_subsystem}/frame_procs/status")
                timeframes_received = munir_status[0].get("hdf", {}).get("frames_written", 0)

                self.timeframes_written = timeframes_received

                if self.timeframe_target > 0:
                    self.acquisition_timeframe_progress = round((self.timeframes_written / self.timeframe_target) * 100, 2)
                else:
                    self.acquisition_timeframe_progress = 0

                if self.acquisition_timeframe_progress >= 100:
                    wait = self.configuration.frames_per_timeframe / 1_000_000
                    wait = 5 if wait > 5 else wait
                    time.sleep(wait)
                    if generation == self.acquisition_progress_generation:
                        self._stop_acquisition()
                    break

                time.sleep(self.acquisition_progress_task_interval)
        except Exception:
            if generation == self.acquisition_progress_generation:
                logging.exception("Acquisition progress monitoring failed; stopping acquisition.")
                self._clear_acquisition_state()
                self._best_effort_stop_acquisition()
        finally:
            if generation == self.acquisition_progress_generation:
                self.acquisition_progress_task_enable = False
            logging.debug("Stopping acquisition progress background task.")

    @run_on_executor
    def _stop_single_frame_preview(self, preview_generation, starting_frame_count):
        """Wait for the histogrammer and liveview to process a single-frame preview."""
        while (
            self.is_previewing
            and self.single_frame_preview_progress_enable
            and preview_generation == self.single_frame_preview_generation
        ):
            histogrammer_running = icc_get(self.histogrammer, "acquisition/run")
            if not histogrammer_running:
                frame_count = icc_get(
                    self.liveview, "histview/mhz/image/frame_count"
                )
                if frame_count > starting_frame_count:
                    logging.debug("Liveview processed single-frame preview, stopping preview mode.")
                    self._stop_preview(expected_generation=preview_generation)
                    return

            time.sleep(self.acquisition_progress_task_interval)