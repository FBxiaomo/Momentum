package com.momentum.mobile;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.Shader;
import android.os.Build;
import android.os.SystemClock;
import android.util.AttributeSet;
import android.view.animation.PathInterpolator;

import com.journeyapps.barcodescanner.ViewfinderView;

/** Native rendering of only the frame from v1-classic.html. ZXing owns camera and decode bounds. */
public final class MomentumViewfinder extends ViewfinderView {
    private static final long SWEEP_DURATION_MS = 2400L;
    private static final int GREEN = 0xff07c160;
    private static final int BRIGHT_GREEN = 0xff3dff96;
    private static final float[] LINE_STOPS = {0f, .2f, .5f, .8f, 1f};
    private static final int[] LINE_COLORS = {0x0007c160, GREEN, BRIGHT_GREEN, GREEN, 0x0007c160};

    private final float density;
    private final Paint cornerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint linePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint glowPaint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final Path corner = new Path();
    private final PathInterpolator ease = new PathInterpolator(.42f, 0f, .58f, 1f);
    private Bitmap glow;
    private int glowWidth = -1;
    private float shaderLeft = Float.NaN;
    private float shaderRight = Float.NaN;
    private long sweepStart = -1L;

    public MomentumViewfinder(Context context, AttributeSet attrs) {
        super(context, attrs);
        density = getResources().getDisplayMetrics().density;
        // Keep the host's real frame and mask, but replace the legacy fixed red laser.
        setMaskColor(0x80000000);
        setLaserVisibility(false);
        cornerPaint.setColor(Color.WHITE);
        cornerPaint.setStyle(Paint.Style.STROKE);
        cornerPaint.setStrokeWidth(dp(4));
        cornerPaint.setStrokeCap(Paint.Cap.BUTT);
        // 26dp CSS corner, 6dp outside radius, with a 2dp outward overlap.
        corner.moveTo(0, dp(24));
        corner.lineTo(0, dp(4));
        corner.quadTo(0, 0, dp(4), 0);
        corner.lineTo(dp(24), 0);
    }

    private float dp(float value) { return density * value; }

    @Override
    public void onDraw(Canvas canvas) {
        // Retain ZXing's normal result bitmap, externally shaded camera preview, and decoder points.
        super.onDraw(canvas);
        final Rect frame = framingRect;
        if (frame == null || frame.isEmpty()) return;
        if (resultBitmap != null || cameraPreview == null || !cameraPreview.isPreviewActive()) {
            sweepStart = -1L;
            return;
        }

        final boolean animated = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled();
        final long now = SystemClock.uptimeMillis();
        if (sweepStart < 0L) sweepStart = now;
        float fraction = ((now - sweepStart) % SWEEP_DURATION_MS) / (SWEEP_DURATION_MS / 2f);
        float progress = animated ? ease.getInterpolation(fraction <= 1f ? fraction : 2f - fraction) : .5f;

        final float left = frame.left + dp(6);
        final float right = frame.right - dp(6);
        final float y = frame.top + dp(8) + Math.max(0, frame.height() - dp(18)) * progress;
        if (right > left && frame.height() > dp(18)) {
            final int save = canvas.save();
            canvas.clipRect(frame);
            drawSweep(canvas, left, right, y);
            canvas.restoreToCount(save);
        }
        // Same corner geometry, mirrored at the four true decoder-frame edges.
        drawCorner(canvas, frame.left, frame.top, 1f, 1f);
        drawCorner(canvas, frame.right, frame.top, -1f, 1f);
        drawCorner(canvas, frame.left, frame.bottom, 1f, -1f);
        drawCorner(canvas, frame.right, frame.bottom, -1f, -1f);
        if (animated && isShown()) postInvalidateOnAnimation();
    }

    private void drawCorner(Canvas canvas, float x, float y, float sx, float sy) {
        final int save = canvas.save();
        canvas.translate(x, y);
        canvas.scale(sx, sy);
        canvas.drawPath(corner, cornerPaint);
        canvas.restoreToCount(save);
    }

    private void drawSweep(Canvas canvas, float left, float right, float y) {
        int lineWidth = Math.max(1, Math.round(right - left));
        if (glow == null || glowWidth != lineWidth) {
            glow = makeGlow(lineWidth);
            glowWidth = lineWidth;
        }
        // Glow is generated only on frame size changes, not every animation frame.
        canvas.drawBitmap(glow, left, y + dp(1) - glow.getHeight() / 2f, glowPaint);
        if (shaderLeft != left || shaderRight != right) {
            linePaint.setShader(new LinearGradient(left, 0, right, 0, LINE_COLORS, LINE_STOPS, Shader.TileMode.CLAMP));
            shaderLeft = left;
            shaderRight = right;
        }
        canvas.drawRoundRect(left, y, right, y + dp(2), dp(2), dp(2), linePaint);
    }

    private Bitmap makeGlow(int width) {
        // Approximate the HTML's two soft green shadows with a cached separable alpha field:
        // close 12dp halo and wider, gently downward 22dp halo. No full-view software blur.
        int radius = Math.max(1, Math.round(dp(30)));
        int height = 2 * radius + 1;
        int[] pixels = new int[width * height];
        float[] fade = new float[width];
        for (int x = 0; x < width; x++) {
            float t = x / (float) Math.max(1, width - 1);
            fade[x] = Math.min(1f, Math.min(t, 1f - t) / .2f);
        }
        for (int row = 0; row < height; row++) {
            double dy = (row - radius) / (double) density;
            double first = .8 * Math.exp(-.5 * Math.pow(dy / 5.5, 2));
            double second = .35 * Math.exp(-.5 * Math.pow((dy - 6) / 10, 2));
            double alpha = 1 - (1 - first) * (1 - second);
            for (int x = 0; x < width; x++) {
                int a = (int) Math.round(255 * Math.min(1, alpha * fade[x]));
                pixels[row * width + x] = (a << 24) | (GREEN & 0x00ffffff);
            }
        }
        Bitmap bitmap = Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888);
        bitmap.setDensity(Bitmap.DENSITY_NONE);
        return bitmap;
    }

    @Override
    protected void onDetachedFromWindow() {
        sweepStart = -1L;
        glow = null;
        glowWidth = -1;
        super.onDetachedFromWindow();
    }
}
