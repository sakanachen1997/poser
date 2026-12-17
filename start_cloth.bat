@echo off
chcp 65001 >nul
rem PoseStudio + 布料模拟服务（长风衣）。需要：Python 3.10+（或 uv）和 Blender 4.x。
rem Blender 不在默认位置时，先设置：set POSER_BLENDER=D:\Blender\blender.exe
cd /d "%~dp0"
where uv >nul 2>nul
if %errorlevel%==0 (
  uv run --with numpy --with scipy --with scikit-image python tools\cloth_server.py --open
  goto :end
)
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 -m pip install --user --quiet numpy scipy scikit-image
  py -3 tools\cloth_server.py --open
  goto :end
)
python -m pip install --user --quiet numpy scipy scikit-image
python tools\cloth_server.py --open
:end
pause
