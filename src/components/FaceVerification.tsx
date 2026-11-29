import { useState, useEffect, useRef } from "react";
import { CameraPreview } from '@capacitor-community/camera-preview';
import type { CameraPreviewOptions } from '@capacitor-community/camera-preview';
import { Capacitor } from '@capacitor/core';
import { Camera as CapacitorCamera } from '@capacitor/camera';
import { supabase } from "@/integrations/supabase/client";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import PermissionDeniedPanel from "@/components/PermissionDeniedPanel";
import { isPermissionDeniedError } from "@/utils/openAppSettings";
import { extractDuplicateFaceDetails, formatDuplicateFaceMessage } from "@/utils/faceReference";
import { Camera as CameraIcon, CheckCircle2, RefreshCw } from "lucide-react";

type FaceVerificationProps = {
  onVerified?: (faceImageBase64: string) => void;
  disabled?: boolean;
  /** open the camera as soon as this mounts (the caller already showed its own "Verify" button) */
  autoStart?: boolean;
};

const CAMERA_SIZE = Math.min(280, Math.max(200, Math.round((typeof window !== 'undefined' ? window.innerHeight : 800) * 0.34)));

type CaptureStep = 'front' | 'side';

// Buttons sit inside the sign-up / complete-profile <form>s, so every one is
// type="button" - a bare <button> defaults to "submit", which made "Take
// Photo" submit the surrounding form and pop the browser's "Please fill out
// this field" bubble.
export default function FaceVerification({ onVerified, disabled, autoStart }: FaceVerificationProps) {
  const [step, setStep] = useState(0); // 0=start, 1=camera-front, 2=camera-side, 3=review, 4=verifying, 5=done
  const [isLoading, setIsLoading] = useState(false);
  const [capturedImages, setCapturedImages] = useState<{ front: string | null; side: string | null }>({ front: null, side: null });
  const [verificationResult, setVerificationResult] = useState<'none' | 'success' | 'duplicate' | 'error'>('none');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Camera access refused: shows the shared panel (Open Settings on iOS, the exact Settings path on Android).
  const [cameraDenied, setCameraDenied] = useState(false);
  const [currentCapture, setCurrentCapture] = useState<CaptureStep>('front');

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraContainerRef = useRef<HTMLDivElement>(null);

  const isNative = Capacitor.isNativePlatform();
  // The live view should behave like a mirror (move left, image moves left).
  // Web camera streams and Android's live preview frames arrive un-mirrored;
  // iOS preview frames are already mirrored by the camera plugin. Captured
  // photos are mirrored on every platform (the plugin does it natively, the
  // web capture below does it on the canvas) so the review matches what the
  // user saw.
  const mirrorLivePreview = !isNative || Capacitor.getPlatform() === 'android';
  // Starts verification automatically once both photos are in (see effect below).
  const autoVerifyTimerRef = useRef<number | null>(null);

  // Native live preview
  const [nativeLiveFrame, setNativeLiveFrame] = useState<string | null>(null);
  const nativeFrameIntervalRef = useRef<number | null>(null);

  // Each camera start gets a number; a start that finishes after a newer one (or after unmount) quietly
  // releases its camera instead of fighting the newer one. React's dev double-mount, or a quick
  // Retake, used to make the first play() abort and show "Please allow camera access" by mistake.
  const startTokenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (autoStart) void startCamera('front');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      startTokenRef.current += 1;
      stopNativeLiveFrameCapture();
      if (isNative) {
        CameraPreview.stop().catch(() => {});
      } else if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, [isNative]);

  function startNativeLiveFrameCapture() {
    if (nativeFrameIntervalRef.current) {
      clearInterval(nativeFrameIntervalRef.current);
    }

    const captureFrame = async () => {
      try {
        const result = await CameraPreview.captureSample({ quality: 50 });
        if (result?.value) {
          const rawDataUri = result.value.startsWith('data:')
            ? result.value
            : `data:image/jpeg;base64,${result.value}`;
          setNativeLiveFrame(rawDataUri);
        }
      } catch {
        // ignore preview frame errors
      }
    };

    captureFrame();
    nativeFrameIntervalRef.current = window.setInterval(captureFrame, 50);
  }

  function stopNativeLiveFrameCapture() {
    if (nativeFrameIntervalRef.current) {
      clearInterval(nativeFrameIntervalRef.current);
      nativeFrameIntervalRef.current = null;
    }
    setNativeLiveFrame(null);
  }

  async function startCamera(captureType: CaptureStep = 'front') {
    if (disabled) return;
    const token = ++startTokenRef.current;
    const stale = () => token !== startTokenRef.current || !mountedRef.current;

    try {
      setIsLoading(true);
      setErrorMessage(null);
      setCameraDenied(false);
      setCurrentCapture(captureType);
      setStep(captureType === 'front' ? 1 : 2);

      if (isNative) {
        try {
          const perm = await CapacitorCamera.requestPermissions({ permissions: ['camera'] });
          if (perm.camera !== 'granted') {
            setCameraDenied(true);
            setStep(0);
            return;
          }
        } catch (e) {
          console.error('[Camera] Permission request failed', e);
          setErrorMessage('Please allow camera access to continue.');
          setStep(0);
          return;
        }

        await new Promise((resolve) => setTimeout(resolve, 100));

        const vv = window.visualViewport;
        const viewportWidth = Math.round(vv?.width ?? window.innerWidth);
        const viewportHeight = Math.round(vv?.height ?? window.innerHeight);

        const previewOptions: CameraPreviewOptions = {
          position: "front",
          parent: "cameraPreview",
          className: "camera-feed",
          disableAudio: true,
          width: viewportWidth,
          height: viewportHeight,
          x: 0,
          y: 0,
          toBack: true,
          enableHighResolution: true,
        } as any;

        await CameraPreview.stop().catch(() => {});
        await CameraPreview.start(previewOptions);
        startNativeLiveFrameCapture();
      } else {
        // Web
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 640 } },
          audio: false,
        });
        if (stale()) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        // a previous stream (Retake) is replaced, not leaked
        if (streamRef.current && streamRef.current !== stream) streamRef.current.getTracks().forEach((t) => t.stop());

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          streamRef.current = stream;
          await videoRef.current.play();
        }
      }
    } catch (error) {
      // A newer start (or leaving the screen) interrupted this one: not a camera problem.
      if (stale() || (error instanceof DOMException && error.name === 'AbortError')) return;
      console.error('Camera error:', error);
      if (isPermissionDeniedError(error)) {
        setCameraDenied(true);
      } else {
        setErrorMessage('Please allow camera access to continue.');
      }
      setStep(0);
    } finally {
      setIsLoading(false);
    }
  }

  async function capturePhoto() {
    try {
      setIsLoading(true);
      let base64 = "";

      if (isNative) {
        const result = await CameraPreview.capture({ quality: 90 });
        base64 = result.value.startsWith('data:') ? result.value : `data:image/jpeg;base64,${result.value}`;
      } else {
        const video = videoRef.current;
        if (video) {
          // Centre-crop the camera frame to a square (most webcams are 16:9 or
          // 4:3 - drawing the whole frame into a square used to squash the
          // face), and mirror it to match the live view.
          const vw = video.videoWidth || 640;
          const vh = video.videoHeight || 640;
          const side = Math.min(vw, vh);
          const sx = (vw - side) / 2;
          const sy = (vh - side) / 2;
          const canvas = document.createElement('canvas');
          canvas.width = 640;
          canvas.height = 640;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.translate(640, 0);
            ctx.scale(-1, 1);
            ctx.drawImage(video, sx, sy, side, side, 0, 0, 640, 640);
            base64 = canvas.toDataURL('image/jpeg', 0.9);
          }
        }
      }

      if (currentCapture === 'front') {
        setCapturedImages(prev => ({ ...prev, front: base64 }));
        // Move to side capture
        if (isNative) {
          // Keep camera running for next capture
        }
        setCurrentCapture('side');
        setStep(2);
      } else {
        setCapturedImages(prev => ({ ...prev, side: base64 }));
        // Done capturing, stop camera
        stopNativeLiveFrameCapture();
        if (isNative) {
          await CameraPreview.stop().catch(() => {});
        } else if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
        }
        setStep(3);
      }
    } catch (error) {
      console.error('Capture error:', error);
      setErrorMessage("Couldn't take the photo. Please try again.");
    } finally {
      setIsLoading(false);
    }
  }

  async function retakePhoto(which: 'front' | 'side' | 'all') {
    if (autoVerifyTimerRef.current) {
      clearTimeout(autoVerifyTimerRef.current);
      autoVerifyTimerRef.current = null;
    }
    setVerificationResult('none');
    setErrorMessage(null);
    
    if (which === 'all') {
      setCapturedImages({ front: null, side: null });
      await startCamera('front');
    } else if (which === 'front') {
      setCapturedImages(prev => ({ ...prev, front: null }));
      await startCamera('front');
    } else {
      setCapturedImages(prev => ({ ...prev, side: null }));
      await startCamera('side');
    }
  }

  async function submitVerification() {
    if (!capturedImages.front || !capturedImages.side) return;

    try {
      setIsLoading(true);
      setStep(4);
      setErrorMessage(null);

      // Use validate_only action - don't index the face yet
      const { data, error } = await supabase.functions.invoke("face-verify", {
        body: {
          action: "validate_only",
          front: capturedImages.front,
        },
      });

      // If error is FunctionsHttpError, it contains the response body
      if (error) {
        if (error instanceof FunctionsHttpError) {
          // Get the error response body
          const errorBody = await error.context.json();
          
          if (errorBody) {
            handleErrorResponse(errorBody);
            return;
          }
        }
        
        // If we have data alongside error (some edge cases)
        if (data) {
          handleErrorResponse(data);
          return;
        }
        
        // Fallback
        setVerificationResult('error');
        setErrorMessage("Couldn't connect. Please try again.");
        setStep(3);
        return;
      }

      // Success case - no error
      if (data?.success === true) {
        setVerificationResult('success');
        setStep(5);
        // Pass the face image to parent - it will be indexed when account is created
        if (onVerified && capturedImages.front) {
          onVerified(capturedImages.front);
        }
        return;
      }

      // Data returned but not success (shouldn't happen with 2xx)
      if (data) {
        handleErrorResponse(data);
        return;
      }

      // No data at all
      setVerificationResult('error');
      setErrorMessage("We didn't hear back. Please try again.");
      setStep(3);

    } catch (err: any) {
      console.error("Submit exception:", err);
      setVerificationResult('error');
      setErrorMessage("You seem to be offline. Check your connection and try again.");
      setStep(3);
    } finally {
      setIsLoading(false);
    }
  }

  function handleErrorResponse(responseData: any) {
    const code = responseData?.code;
    const errorMsg = responseData?.error;

    if (code === 'DUPLICATE_FACE') {
      setVerificationResult('duplicate');
      setErrorMessage(formatDuplicateFaceMessage(extractDuplicateFaceDetails(responseData)));
      setStep(3);
      return;
    }

    if (code === 'NO_FACE') {
      setVerificationResult('error');
      setErrorMessage("We couldn't see your face. Make sure it's fully in the frame.");
      setStep(3);
      return;
    }

    if (code === 'LOW_CONFIDENCE') {
      setVerificationResult('error');
      setErrorMessage("That photo was a bit blurry or dark. Find better light and try again.");
      setStep(3);
      return;
    }

    if (code === 'INDEX_FAILED' || code === 'VALIDATION_FAILED') {
      setVerificationResult('error');
      setErrorMessage("Couldn't read that photo. Try again in better light.");
      setStep(3);
      return;
    }

    // Use server error message if available
    if (errorMsg) {
      setVerificationResult('error');
      setErrorMessage(errorMsg);
      setStep(3);
      return;
    }

    // Generic fallback
    setVerificationResult('error');
    setErrorMessage("Couldn't verify you this time. Please try again.");
    setStep(3);
  }

  // Both photos captured -> give the user a beat to see them, then verify
  // automatically. Only for a fresh pair (verificationResult 'none'): after a
  // failed attempt the user retakes or taps "Try again" themselves.
  useEffect(() => {
    if (step !== 3 || verificationResult !== 'none' || !capturedImages.front || !capturedImages.side) return;
    autoVerifyTimerRef.current = window.setTimeout(() => {
      autoVerifyTimerRef.current = null;
      void submitVerification();
    }, 1000);
    return () => {
      if (autoVerifyTimerRef.current) {
        clearTimeout(autoVerifyTimerRef.current);
        autoVerifyTimerRef.current = null;
      }
    };
    // submitVerification reads the same capturedImages this effect keys on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, verificationResult, capturedImages.front, capturedImages.side]);

  function getInstruction(): string {
    if (currentCapture === 'front') {
      return "Look straight at the camera";
    }
    return "Turn your head slightly to the side";
  }

  function getCaptureLabel(): string {
    if (currentCapture === 'front') {
      return "Photo 1 of 2: Front";
    }
    return "Photo 2 of 2: Side";
  }

  const isCameraStep = step === 1 || step === 2;

  return (
    <div className="space-y-4">
      {/* Camera View */}
      {isCameraStep && (
        <div className="space-y-4 animate-fade-in">
          {/* Hidden native container */}
          {isNative && (
            <div
              id="cameraPreview"
              ref={cameraContainerRef}
              style={{ position: 'fixed', width: 1, height: 1, opacity: 0, pointerEvents: 'none', zIndex: -9999 }}
            />
          )}

          {/* Progress indicator */}
          <div className="flex justify-center gap-2 mb-2">
            <div className={`w-2.5 h-2.5 rounded-full ${step >= 1 ? 'bg-pink-500' : 'bg-white/25'}`} />
            <div className={`w-2.5 h-2.5 rounded-full ${step >= 2 ? 'bg-pink-500' : 'bg-white/25'}`} />
          </div>

          <p className="text-center text-gray-200 text-sm font-medium">{getCaptureLabel()}</p>

          <div className="relative mx-auto" style={{ width: CAMERA_SIZE, height: CAMERA_SIZE }}>
            {/* Native preview */}
            {isNative && (
              <div
                className="rounded-full overflow-hidden border-4 border-pink-500/40 shadow-2xl bg-black"
                style={{ width: CAMERA_SIZE, height: CAMERA_SIZE, position: 'relative', margin: '0 auto', borderRadius: '50%' }}
              >
                {nativeLiveFrame ? (
                  <img
                    src={nativeLiveFrame}
                    alt="Camera preview"
                    className="w-full h-full object-cover rounded-full"
                    style={mirrorLivePreview ? { transform: 'scaleX(-1)' } : undefined}
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center">
                    <CameraIcon className="w-12 h-12 text-white/50 animate-pulse" />
                  </div>
                )}
              </div>
            )}

            {/* Web preview */}
            {!isNative && (
              <div
                id="cameraPreview"
                ref={cameraContainerRef}
                className="camera-feed rounded-full overflow-hidden border-4 border-pink-500/40 shadow-2xl bg-black"
                style={{ width: CAMERA_SIZE, height: CAMERA_SIZE, position: 'relative', margin: '0 auto', borderRadius: '50%' }}
              >
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover rounded-full"
                  style={mirrorLivePreview ? { transform: 'scaleX(-1)' } : undefined}
                />
              </div>
            )}

            {/* Face guide overlay */}
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none" style={{ zIndex: 10 }}>
              <div className="w-48 h-64 border-2 border-white/40 border-dashed rounded-full" />
            </div>

            {/* Instruction */}
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none" style={{ zIndex: 20 }}>
              <div className="bg-black/40 px-6 py-2 rounded-full backdrop-blur-sm">
                <p className="text-white/90 font-medium text-sm">{getInstruction()}</p>
              </div>
            </div>
          </div>

          {/* Thumbnails */}
          <div className="flex justify-center gap-4">
            <div className="flex flex-col items-center">
              <div className={`w-14 h-14 rounded-full border-2 overflow-hidden ${capturedImages.front ? 'border-green-400' : 'border-neutral-600'} bg-neutral-800`}>
                {capturedImages.front ? (
                  <img src={capturedImages.front} alt="Front" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-gray-400 text-xs">Front</div>
                )}
              </div>
              <span className="text-xs text-gray-400 mt-1">{capturedImages.front ? '✓' : '1'}</span>
            </div>
            <div className="flex flex-col items-center">
              <div className={`w-14 h-14 rounded-full border-2 overflow-hidden ${capturedImages.side ? 'border-green-400' : 'border-neutral-600'} bg-neutral-800`}>
                {capturedImages.side ? (
                  <img src={capturedImages.side} alt="Side" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-gray-400 text-xs">Side</div>
                )}
              </div>
              <span className="text-xs text-gray-400 mt-1">{capturedImages.side ? '✓' : '2'}</span>
            </div>
          </div>

          {/* Capture Button */}
          <Button
            type="button"
            onClick={capturePhoto}
            disabled={isLoading}
            variant="primary"
            size="lg"
            className="w-full"
          >
            <CameraIcon className="mr-2 h-5 w-5" />
            {isLoading ? "Taking photo..." : "Take photo"}
          </Button>
        </div>
      )}

      {/* Review Captured Images */}
      {step === 3 && (
        <div className="space-y-4 animate-fade-in">
          <p className="text-center text-gray-200 text-sm font-medium">
            {verificationResult === 'none' ? 'Looks good. Verifying now…' : 'Review your photos'}
          </p>

          <div className="flex justify-center gap-4">
            <div className="flex flex-col items-center">
              <div className={`w-24 h-24 rounded-full border-4 overflow-hidden shadow-lg ${verificationResult === 'error' || verificationResult === 'duplicate' ? 'border-red-400' : 'border-pink-500/40'}`}>
                {capturedImages.front && (
                  <img src={capturedImages.front} alt="Front" className="w-full h-full object-cover" />
                )}
              </div>
              <span className="text-xs text-gray-400 mt-2">Front</span>
            </div>
            <div className="flex flex-col items-center">
              <div className={`w-24 h-24 rounded-full border-4 overflow-hidden shadow-lg ${verificationResult === 'error' || verificationResult === 'duplicate' ? 'border-red-400' : 'border-pink-500/40'}`}>
                {capturedImages.side && (
                  <img src={capturedImages.side} alt="Side" className="w-full h-full object-cover" />
                )}
              </div>
              <span className="text-xs text-gray-400 mt-2">Side</span>
            </div>
          </div>

          {/* Error Message */}
          {errorMessage && (
            <div className={`p-3 rounded-lg text-sm text-center ${verificationResult === 'duplicate' ? 'bg-amber-950/40 text-amber-300 border border-amber-500/40' : 'bg-red-950/40 text-red-300 border border-red-500/40'}`}>
              {errorMessage}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex gap-3">
            <Button
              type="button"
              onClick={() => retakePhoto('all')}
              variant="line"
              size="lg"
              className="flex-1 text-white"
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Retake
            </Button>
            {/* Verification starts on its own after capture; this is only
                needed to retry after a failed attempt. */}
            {verificationResult !== 'none' && (
              <Button
                type="button"
                onClick={submitVerification}
                disabled={isLoading}
                variant="primary"
                size="lg"
                className="flex-1"
              >
                {isLoading ? "Verifying..." : "Try again"}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Verifying */}
      {step === 4 && (
        <div className="text-center space-y-4 animate-fade-in py-8">
          <div className="animate-spin h-12 w-12 border-4 border-pink-500 border-t-transparent rounded-full mx-auto" />
          <p className="text-gray-100 font-medium">Checking it's you...</p>
          <p className="text-sm text-gray-400">This only takes a moment</p>
        </div>
      )}

      {/* Success */}
      {step === 5 && (
        <div className="text-center space-y-4 animate-fade-in">
          <div className="w-16 h-16 bg-green-950/50 rounded-full flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-10 h-10 text-green-400" />
          </div>
          <div>
            <p className="text-green-400 font-semibold">You're verified</p>
            <p className="text-sm text-gray-300 mt-1">Thanks for helping keep DripLove real</p>
          </div>
        </div>
      )}

      {/* Start Button */}
      {step === 0 && (
        <div className="space-y-3">
          <Button
            type="button"
            onClick={() => startCamera('front')}
            disabled={isLoading || disabled}
            variant="primary"
            size="lg"
            className="w-full"
          >
            <CameraIcon className="mr-2 h-5 w-5" />
            {isLoading ? "Opening camera..." : "Start face check"}
          </Button>
          {disabled && (
            <p className="text-xs text-amber-400 text-center">Add your first and last name to start</p>
          )}
          {cameraDenied && (
            <PermissionDeniedPanel kind="camera" onRetry={() => startCamera(currentCapture)} />
          )}
          {errorMessage && (
            <p className="text-xs text-red-400 text-center">{errorMessage}</p>
          )}
        </div>
      )}
    </div>
  );
}
