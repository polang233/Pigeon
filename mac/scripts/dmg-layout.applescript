-- 让访达把 dmg 安装窗口摆好：图标视图、不要工具栏和边栏、窗口大小、背景图、三个图标的位置。
-- build-dmg.sh 在挂着的可写镜像上调它：osascript dmg-layout.applescript <卷名> <说明文件名>
-- 坐标和 dmg-background.swift 画的是一套（窗口内容区 640×480，原点在左上，位置是图标中心）。
-- 不碰状态栏、路径栏：用脚本设它们改的是打包这台机器上访达的全局设置（实测），而且看的人那边照样按自己的设置显示。
-- 所以窗口留高一点，底下 40 多点只有底色，那两条栏开着也挡不住东西。工具栏是按窗口记的，可以关。
-- 摆完读回来打印“位置 Pigeon.app x,y”这样的几行，build-dmg.sh 拿去核对。
on run argv
	set volName to item 1 of argv
	set readmeName to item 2 of argv
	tell application "Finder"
		tell disk volName
			open
			set cw to container window
			set current view of cw to icon view
			set toolbar visible of cw to false
			-- 左上角放在 (200, 120)，内容区 640×480，再加标题栏 28
			set the bounds of cw to {200, 120, 840, 628}
			set opts to the icon view options of cw
			set arrangement of opts to not arranged
			set icon size of opts to 96
			set text size of opts to 13
			set background picture of opts to file ".background:background.tiff"
			set position of item "Pigeon.app" of cw to {170, 200}
			set position of item "Applications" of cw to {470, 200}
			set position of item readmeName of cw to {470, 340}
			close
			open
			-- 关掉再开是新窗口，要重新取
			set cw to container window
			update without registering applications
			delay 2
			-- 新版访达（macOS 27 实测）第一次摆会把图标整体往下挪一截（27 点），第二次照设的摆；读回来对不上就按原坐标再摆一次
			set dy to (item 2 of (get position of item "Pigeon.app" of cw)) - 200
			set dx to (item 1 of (get position of item "Pigeon.app" of cw)) - 170
			if dx is not 0 or dy is not 0 then
				set position of item "Pigeon.app" of cw to {170, 200}
				set position of item "Applications" of cw to {470, 200}
				set position of item readmeName of cw to {470, 340}
				close
				open
				set cw to container window
				update without registering applications
				delay 2
			end if
			set out to "位置 Pigeon.app " & (item 1 of (get position of item "Pigeon.app" of cw)) & "," & (item 2 of (get position of item "Pigeon.app" of cw)) & linefeed
			set out to out & "位置 Applications " & (item 1 of (get position of item "Applications" of cw)) & "," & (item 2 of (get position of item "Applications" of cw)) & linefeed
			set out to out & "位置 说明 " & (item 1 of (get position of item readmeName of cw)) & "," & (item 2 of (get position of item readmeName of cw)) & linefeed
			set b to bounds of cw
			set out to out & "窗口 " & (item 1 of b) & "," & (item 2 of b) & "," & (item 3 of b) & "," & (item 4 of b)
			close
		end tell
	end tell
	return out
end run
