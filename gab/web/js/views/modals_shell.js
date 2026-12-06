// GameAutomationBox (GAB) - 全局静态模态框 DOM 模板宿主

const APP_MODALS_HTML = `
    <!-- 弹窗 2：开放式脚本适配器中心 (Adapter Center - 阅览、编辑、实测) -->
    <div id="adapterCenterModal" class="modal-backdrop">
        <div class="modal-content modal-wide-1080">
            <div class="card-header u-shrink-0">
                <div>
                    <div class="card-title flex-row gap-2">
                        <span>🧩 自动化脚本适配器中心</span>
                        <span class="tag surface-active-pill">白盒开放规范</span>
                    </div>
                    <div class="text-muted-sm mt-2px">
                        在线阅览、编辑适配器 YAML 规则并支持对本地目录进行特征探测实测
                    </div>
                </div>
                <div class="flex-row gap-2">
                    <button class="btn btn-sm btn-primary" onclick="promptCreateAdapter()">
                        <svg class="icon icon-sm" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                        <span>新建适配器</span>
                    </button>
                    <button class="btn-icon" onclick="closeModal('adapterCenterModal')" title="关闭">
                        <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                    </button>
                </div>
            </div>

            <div class="adapter-center-container">
                <div class="adapter-nav-col">
                    <div class="adapter-nav-header">
                        <span>已注册适配器 (<span id="adapterCountSpan">0</span>)</span>
                        <button class="btn-icon icon-22" onclick="loadAdaptersList()" title="刷新列表">
                            <svg class="icon icon-sm" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
                        </button>
                    </div>
                    <div id="adapterNavList" class="adapter-nav-list"></div>
                </div>

                <div class="adapter-content-col">
                    <div class="adapter-content-header">
                        <div>
                            <div class="flex-row gap-2">
                                <span class="modal-title-lg" id="adapterActiveTitle">选择适配器</span>
                                <span id="adapterActiveTag" class="tag"></span>
                            </div>
                            <div class="text-muted-xs u-mt-xs" id="adapterActiveDesc"></div>
                        </div>
                        <div class="flex-row gap-2">
                            <button id="btnDiscardAdapterDraft" class="btn btn-sm u-hidden" onclick="discardAdapterDraft()">丢弃草稿</button>
                            <button id="btnDeleteAdapter" class="btn btn-sm btn-danger u-hidden" onclick="deleteActiveAdapter()">删除适配器</button>
                            <button id="btnSaveAdapterYaml" class="btn btn-sm btn-primary" onclick="saveActiveAdapterYaml()">
                                <svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>
                                <span>保存 YAML 规则</span>
                            </button>
                        </div>
                    </div>

                    <div id="adapterDraftBanner" class="adapter-draft-banner u-hidden"></div>

                    <div class="adapter-tabs-bar">
                        <div id="atab_preview" class="adapter-tab-item active" onclick="switchAdapterTab('preview')">可视化规则预览</div>
                        <div id="atab_editor" class="adapter-tab-item" onclick="switchAdapterTab('editor')">YAML 规则源码编辑器</div>
                        <div id="atab_test" class="adapter-tab-item" onclick="switchAdapterTab('test')">本地路径特征实测</div>
                    </div>

                    <div id="apane_preview" class="adapter-tab-pane">
                        <div id="adapterVisualContent"></div>
                    </div>

                    <div id="apane_editor" class="adapter-tab-pane u-hidden">
                        <textarea id="adapterYamlTextarea" class="adapter-yaml-box" placeholder="正在加载适配器 YAML 源码..." oninput="onAdapterYamlInput()"></textarea>
                    </div>

                    <div id="apane_test" class="adapter-tab-pane u-hidden">
                        <div class="remote-pin-card">
                            <div class="heading-13-mb">目标本地目录测试路径</div>
                            <div class="flex gap-2">
                                <input id="adapterTestDirInput" class="input u-flex-1" placeholder="例如 D:\\Tools\\MyScript">
                                <button class="btn btn-primary" onclick="runAdapterDirectoryTest()">立即探测测试</button>
                            </div>
                        </div>
                        <div class="remote-qr-card" id="adapterTestResultBox">
                            <div class="modal-heading-md" id="adapterTestStatusTitle"></div>
                            <div class="text-muted-sm lh-loose" id="adapterTestDetails"></div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>

    <!-- 弹窗 3：添加序列步骤 -->
    <div id="addStepModal" class="modal-backdrop">
        <div class="modal-content modal-w-540">
            <div class="card-header">
                <div class="card-title">添加任务步骤</div>
                <button class="btn-icon" onclick="closeModal('addStepModal')" title="关闭">
                    <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>
            <div class="flex-col gap-35 u-mt-4">
                <div class="form-group">
                    <label class="u-fw-600">选择脚本</label>
                    <div id="addStepToolSelect" class="flow-picker u-w-full" data-val=""></div>
                </div>

                <div class="surface-notice-card" id="addStepToolPreview"></div>

                <div class="form-group">
                    <label class="u-fw-600">启动参数模式</label>
                    <div id="addStepParamModeSelect" class="gab-select u-w-full" data-val="preset"></div>
                </div>

                <div class="surface-inset-bar" id="addStepPresetNotice" title="当前步骤将动态跟随脚本库预设参数生效">
                    <div class="flex-col gap-2px flex-1">
                        <span class="text-sub-xs">当前脚本库预设参数：</span>
                        <code id="addStepPresetVal" class="add-step-preset-code">(未配置参数)</code>
                    </div>
                </div>

                <div id="addStepCustomContainer" class="form-group u-hidden">
                    <div class="flex-between u-mb-1">
                        <label class="fw-600 u-mb-0">自定义覆盖参数</label>
                        <button type="button" class="btn btn-sm btn-xs-22" onclick="copyToolArgsToAddStepInput()">复制库参数</button>
                    </div>
                    <input id="addStepOverrideArgs" class="input font-mono" placeholder="输入自定义命令行参数，如 -o -c">
                    <div class="text-sub-xs u-mt-1">
                        该步骤将使用此处的自定义参数启动，不再受脚本库预设修改的影响。
                    </div>
                    <div class="u-mt-2">
                        <div class="form-caption-115">可选快捷预设 (点击填入)</div>
                        <div class="flex flex-wrap gap-sm u-mb-2" id="addStepPresetsBox"></div>
                        <div class="modal-cli-preview" id="addStepOptionsBox"></div>
                    </div>
                </div>

                <div class="form-row">
                    <div class="form-group">
                        <label class="u-fw-600">执行后等待</label>
                        <div class="input-addon">
                            <input id="addStepWaitSeconds" type="number" class="input" value="10" min="0" max="3600">
                            <span class="input-addon-suffix">秒</span>
                        </div>
                        <div class="text-sub-xs u-mt-1">
                            当前步骤执行完成后，等待指定缓冲时间再进入下一步。
                        </div>
                    </div>
                    <div class="form-group justify-center pt-10">
                        <label class="check-row-md">
                            <input type="checkbox" id="addStepEnabled" checked> 启用该步骤
                        </label>
                    </div>
                </div>

                <div class="modal-actions-end-xs">
                    <button class="btn" onclick="closeModal('addStepModal')">取消</button>
                    <button class="btn btn-primary" onclick="confirmAddStep()">添加步骤</button>
                </div>
            </div>
        </div>
    </div>

    <!-- 弹窗 4：新建或编辑游戏条目 -->
    <div id="gameModal" class="modal-backdrop">
        <div class="modal-content modal-w-520">
            <div class="card-header">
                <div id="gameModalTitle" class="card-title">新建游戏条目</div>
                <button class="btn-icon" onclick="closeModal('gameModal')" title="关闭">
                    <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>
            <div class="flex-col gap-3 u-mt-4">
                <input type="hidden" id="modalGameId" value="">
                <input type="hidden" id="modalGameIconKey" value="generic">
                <div class="grid-1-156">
                    <div class="form-group">
                        <label class="u-fw-600">游戏显示名称</label>
                        <input id="modalGameName" class="input" placeholder="输入游戏显示名称">
                    </div>
                    <div class="form-group">
                        <label class="u-fw-600">运行平台</label>
                        <div id="modalGamePlatform" class="gab-select u-w-full" data-val="emulator"></div>
                    </div>
                </div>
                <div class="form-group">
                    <label id="modalGameExecLabel" class="form-label-strong">游戏路径 (可执行文件，直读图标)</label>
                    <div class="flex-row gap-25">
                        <div id="modalGameIconPreview" class="game-modal-icon-preview" title="游戏图标预览"></div>
                        <div class="input-group u-flex-1">
                            <input id="modalGameExecPath" class="input" placeholder="如 D:\\Games\\ZenlessZoneZero\\ZenlessZoneZero.exe" oninput="onModalGameExecPathInput()" onchange="refreshModalGameIconPreview()">
                            <button class="btn-icon btn-md" onclick="pickGameExecForModal()" title="浏览游戏可执行文件 (.exe / .lnk / .ico)">
                                <svg class="icon" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                            </button>
                        </div>
                    </div>
                    <div class="text-sub-xs u-mt-1" id="modalGameIconHint">填入 .exe / .lnk / .ico 路径后自动读取可执行文件图标</div>
                </div>
                <div id="modalGameEmuRow" class="form-group">
                    <div class="grid-name-count">
                        <div>
                            <label class="form-label-block">模拟器目录</label>
                            <div class="input-group">
                                <input id="modalGameEmuDir" class="input" placeholder="如 J:\\leidian\\LDPlayer14 (自动识别雷电/MuMu/夜神/逍遥)">
                                <button class="btn-icon btn-md" onclick="pickFolderForField('modalGameEmuDir')" title="浏览目录">
                                    <svg class="icon" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                                </button>
                            </div>
                        </div>
                        <div>
                            <label class="form-label-block">实例索引</label>
                            <input id="modalGameEmuIndex" type="number" class="input" value="0" min="0" max="64">
                        </div>
                    </div>
                    <div class="emu-adb-grid">
                        <div>
                            <label class="form-label-strong">Android 包名 <span class="form-label-sub">(选填，ADB 精准启动/监控)</span></label>
                            <div class="input-group">
                                <input id="modalGameAndroidPkg" class="input" placeholder="如 com.bilibili.fatego" onchange="refreshModalGameIconPreview()">
                                <button id="btnScanEmuPkgs" class="btn btn-nowrap" onclick="scanEmulatorPackagesForModal()" title="从已启动的模拟器实例扫描已安装应用包名">扫描包名</button>
                            </div>
                        </div>
                        <div>
                            <label class="form-label-strong">ADB 地址 <span class="form-label-sub">(留空自动推导)</span></label>
                            <input id="modalGameAdbAddr" class="input" placeholder="如 127.0.0.1:5555">
                        </div>
                    </div>
                    <div id="modalGamePkgList" class="emu-pkg-panel"></div>
                </div>
                <div class="form-group">
                    <label class="u-fw-600">游戏进程名称 <span class="form-label-sub">(可选覆盖/补充，逗号分隔)</span></label>
                    <div class="input-group">
                        <input id="modalGameProcesses" class="input" placeholder="留空自动按目录/驱动识别；可点右侧探测或手动覆盖">
                        <button id="btnProbeGameProcs" class="btn btn-nowrap" onclick="probeGameProcessesForModal()" title="基于安装目录、模拟器驱动与当前运行进程探测候选">探测进程</button>
                    </div>
                    <div id="modalGameProcList" class="emu-pkg-panel"></div>
                    <div class="text-sub-xs u-mt-xs">PC 客户端自动按安装目录识别，模拟器自动由驱动接管；仅特殊多进程或启动器分离时需显式覆写</div>
                </div>
                <div class="modal-actions-end-sm">
                    <button class="btn" onclick="closeModal('gameModal')">取消</button>
                    <button class="btn btn-primary" onclick="confirmSaveGameModal()">保存游戏条目</button>
                </div>
            </div>
        </div>
    </div>

    <!-- 适配器契约与配置模态框 -->
    <div id="adapterModal" class="modal-backdrop" onclick="if(event.target === this) closeModal('adapterModal')">
        <div class="modal-content modal-wide-840">
            <div class="card-header modal-header-bar">
                <div class="card-title flex-row gap-2">
                    <svg class="icon" viewBox="0 0 24 24"><line x1="4" y1="21" x2="4" y2="14"></line><line x1="4" y1="10" x2="4" y2="3"></line><line x1="12" y1="21" x2="12" y2="12"></line><line x1="12" y1="8" x2="12" y2="3"></line><line x1="20" y1="21" x2="20" y2="16"></line><line x1="20" y1="12" x2="20" y2="3"></line><line x1="1" y1="14" x2="7" y2="14"></line><line x1="9" y1="8" x2="15" y2="8"></line><line x1="17" y1="16" x2="23" y2="16"></line></svg>
                    <span id="adapterModalTitle">适配器</span>
                </div>
                <button class="btn-icon" onclick="closeModal('adapterModal')" title="关闭">
                    <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>
            <div class="modal-scroll-pane" id="adapterModalBody"></div>
        </div>
    </div>

    <!-- 工具内部任务序列与外部配置编辑模态框 -->
    <div id="toolConfigModal" class="modal-backdrop" onclick="if(event.target === this) closeModal('toolConfigModal')">
        <div class="modal-content cfg-modal-shell">
            <div class="card-header cfg-modal-header">
                <div class="card-title cfg-modal-title-wrap">
                    <svg class="icon" viewBox="0 0 24 24"><path d="M10 6h11"></path><path d="M10 12h11"></path><path d="M10 18h11"></path><polyline points="3 6 4 7 6 5"></polyline><polyline points="3 12 4 13 6 11"></polyline><polyline points="3 18 4 19 6 17"></polyline></svg>
                    <span id="toolConfigModalTitle">任务序列与配置</span>
                </div>
                <button class="btn-icon" onclick="closeModal('toolConfigModal')" title="关闭">
                    <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>
            <div class="cfg-modal-body" id="toolConfigModalBody"></div>
        </div>
    </div>

    <!-- 确认操作弹窗 -->
    <div id="confirmModal" class="modal-backdrop">
        <div class="modal-content confirm-modal-content">
            <div class="confirm-modal-header">
                <div class="confirm-modal-icon" id="confirmModalIcon">
                    <svg class="icon icon-lg" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
                </div>
                <div class="u-flex-1">
                    <div id="confirmModalTitle" class="confirm-modal-title">请确认操作</div>
                    <div id="confirmModalMessage" class="confirm-modal-message">确定要执行此操作吗？</div>
                </div>
            </div>
            <div class="confirm-modal-actions">
                <button id="confirmModalCancelBtn" class="btn" onclick="resolveConfirmDialog(false)">取消</button>
                <button id="confirmModalAltBtn" class="btn btn-primary u-hidden" onclick="resolveConfirmDialog('alt')">仅关闭窗口</button>
                <button id="confirmModalOkBtn" class="btn btn-danger" onclick="resolveConfirmDialog(true)">确认</button>
            </div>
        </div>
    </div>

    <!-- 运行历史终端留档日志弹窗 -->
    <div id="historyLogModal" class="modal-backdrop">
        <div class="modal-content modal-content-xl">
            <div class="card-header modal-topbar-pad">
                <div class="flex-row gap-2">
                    <svg class="icon" viewBox="0 0 24 24"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>
                    <span class="title-135" id="histLogTitle">运行留档终端日志</span>
                    <span id="histLogStatusBadge" class="tag">已完成</span>
                </div>
                <div class="flex-row gap-2">
                    <button class="btn btn-sm" onclick="copyCurrentHistoryLog()" title="复制全部终端日志到剪贴板">
                        <svg class="icon" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                        <span>复制日志</span>
                    </button>
                    <button class="btn btn-sm" onclick="openCurrentHistoryLogInEditor()" title="在 Windows 系统默认记事本中打开本地 .log 留档文件">
                        <svg class="icon" viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
                        <span>系统记事本打开</span>
                    </button>
                    <button class="btn-icon" onclick="closeModal('historyLogModal')" title="关闭">
                        <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                    </button>
                </div>
            </div>
            <div class="modal-log-meta">
                <span id="histLogMetaFile">日志文件: -</span>
                <span id="histLogMetaDuration">耗时: -</span>
            </div>
            <div class="modal-log-wrap">
                <pre id="histLogContent" class="hist-log-pre"></pre>
            </div>
        </div>
    </div>

    <!-- 安卓移动入口与远程控制弹窗 -->
    <div id="remotePortalModal" class="modal-backdrop" onclick="if(event.target === this) closeModal('remotePortalModal')">
        <div class="modal-content modal-wide-860">
            <div class="card-header modal-section-divider">
                <div>
                    <div class="card-title flex-row gap-2">
                        <svg class="icon" viewBox="0 0 24 24"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>
                        <span>安卓端 GAB 入口与远程控制</span>
                        <span id="remoteBindBadge" class="tag">仅本机 (127.0.0.1)</span>
                    </div>
                    <div class="text-muted-sm u-mt-xs">
                        手机浏览器扫码打开后选择「添加到主屏幕」，即可在安卓桌面生成独立全屏 App 入口。
                    </div>
                </div>
                <button class="btn-icon" onclick="closeModal('remotePortalModal')" title="关闭">
                    <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>

            <div class="remote-portal-grid">
                <div class="remote-portal-col">
                    <div id="remoteRestartNotice" class="remote-notice-bar u-hidden">
                        <span>监听绑定配置已变更，需重启服务生效。</span>
                        <button class="btn btn-sm btn-primary" onclick="restartGabRemoteBinding()">立即重启生效</button>
                    </div>

                    <div class="remote-panel-box">
                        <div class="setting-row u-py-2">
                            <div class="setting-info">
                                <div class="setting-label">开启局域网 / 远程接入 (0.0.0.0)</div>
                                <div class="setting-sub">允许同一 Wi-Fi 或异地组网 (Tailscale/Radmin/FRP) 连接本机 GAB</div>
                            </div>
                            <div class="setting-control">
                                <input type="checkbox" id="remEnabledChk" onchange="onRemoteFieldPreviewChange()">
                            </div>
                        </div>

                        <div class="setting-row u-py-2">
                            <div class="setting-info">
                                <div class="setting-label">远程访问强制口令 (PIN)</div>
                                <div class="setting-sub">本机桌面与 Tauri 窗口免校验，所有非本机 IP 请求均需输入口令</div>
                            </div>
                            <div class="setting-control">
                                <input type="checkbox" id="remRequirePinChk" checked>
                            </div>
                        </div>

                        <div class="form-group u-mt-2">
                            <label class="form-label-block-5">访问口令 (4~16 位)</label>
                            <div class="input-group">
                                <input id="remPinInput" class="input" placeholder="留空开启时将自动生成 6 位数字口令">
                                <button class="btn" onclick="regenerateRemotePinNow()">随机生成</button>
                            </div>
                        </div>

                        <div class="form-group u-mt-25">
                            <label class="form-label-block-5">自定义远程地址 (可选)</label>
                            <input id="remCustomUrlInput" class="input" placeholder="如 http://100.64.0.5:8765 或 https://gab.example.com">
                            <div class="text-sub-xs u-mt-1">
                                外出使用 Tailscale / ZeroTier / FRP 内网穿透时，填在此处可快速生成对应二维码。
                            </div>
                        </div>

                        <div class="remote-firewall-row">
                            <div>
                                <div class="fw-600 text-sm">Windows 防火墙入站状态</div>
                                <div class="text-sub-xs mt-2px" id="remFirewallText">检测中...</div>
                            </div>
                            <button id="remFirewallBtn" class="btn btn-sm" onclick="allowRemoteFirewallNow()">一键放行端口</button>
                        </div>

                        <div class="flex gap-2 u-mt-3">
                            <button class="btn u-flex-1" onclick="saveRemotePortalConfig(false)">保存配置</button>
                            <button class="btn btn-primary u-flex-1" onclick="saveRemotePortalConfig(true)">保存并重启服务</button>
                        </div>
                    </div>
                </div>

                <div class="remote-portal-col">
                    <div class="remote-panel-box flex-col items-center">
                        <div class="u-w-full u-mb-3">
                            <label class="form-label-sm-block">选择接入地址</label>
                            <div id="remoteEndpointSelect" class="gab-select u-w-full" data-val=""></div>
                        </div>

                        <label class="modal-checkbox-row">
                            <input type="checkbox" id="remWithPairChk" onchange="refreshSelectedRemoteQr()">
                            <span>附带 5 分钟一次性免密配对码 (扫码即登)</span>
                        </label>

                        <div id="remoteQrBox" class="remote-qr-box">
                            <span class="text-muted-12">正在生成二维码...</span>
                        </div>

                        <div id="remoteQrUrlText" class="remote-qr-url">-</div>

                        <div class="flex gap-2 u-w-full u-mt-25">
                            <button class="btn btn-sm u-flex-1" onclick="copyRemoteMobileUrl()">复制链接</button>
                            <button class="btn btn-sm btn-primary u-flex-1" onclick="previewMobilePortalLocally()">本机预览移动端</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>

    <!-- 弹窗：新建适配器草稿（支持参考本地目录自动探测预填） -->
    <div id="createAdapterModal" class="modal-backdrop" onclick="if(event.target === this) closeModal('createAdapterModal')">
        <div class="modal-content modal-w-540">
            <div class="card-header">
                <div class="card-title">新建脚本适配器草稿</div>
                <button class="btn-icon" onclick="closeModal('createAdapterModal')" title="关闭">
                    <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>
            <div class="flex-col gap-3 u-mt-4">
                <div class="form-row">
                    <div class="form-group">
                        <label class="u-fw-600">适配器英文 ID</label>
                        <input id="createAdapterIdInput" class="input font-mono" placeholder="如 my_game_script">
                    </div>
                    <div class="form-group">
                        <label class="u-fw-600">显示名称</label>
                        <input id="createAdapterNameInput" class="input" placeholder="如 我的自动化脚本">
                    </div>
                </div>

                <div class="form-group">
                    <label class="u-fw-600">用途简述 <span class="form-label-sub">(选填)</span></label>
                    <input id="createAdapterDescInput" class="input" placeholder="如 支持 --auto 参数与 stdout 完成态识别">
                </div>

                <div class="form-group">
                    <label class="u-fw-600">参考本地目录预填草稿 <span class="form-label-sub">(选填，推荐)</span></label>
                    <div class="input-group">
                        <input id="createAdapterRefDirInput" class="input" placeholder="留空按标准空白模板生成；填入后自动探测入口/PE/--help/.git">
                        <button class="btn-icon btn-md" onclick="pickFolderForField('createAdapterRefDirInput')" title="浏览本地工具目录">
                            <svg class="icon" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                        </button>
                    </div>
                    <div class="text-sub-xs u-mt-1">
                        仅生成预填草稿进入编辑器，不会立即写入正式列表；请人工校验特征文件、隐式开关、日志关键词及 Web 服务端口后再保存。
                    </div>
                </div>

                <div class="modal-actions-end-xs">
                    <button class="btn" onclick="closeModal('createAdapterModal')">取消</button>
                    <button id="btnSubmitCreateAdapterDraft" class="btn btn-primary" onclick="submitCreateAdapterDraft()">生成草稿进入编辑器</button>
                </div>
            </div>
        </div>
    </div>

    <!-- 弹窗 9：本地 tools/ 目录扫描与批量确认导入 -->
    <div id="toolsDiscoveryModal" class="modal-backdrop">
        <div class="modal-content discovery-modal-content">
            <div class="discovery-modal-header">
                <div class="discovery-modal-heading">
                    <div class="modal-title-lg">扫描本地 tools/ 脚本目录</div>
                    <button type="button" class="discovery-path-link font-mono" onclick="openLocalToolsFolder()" title="点击在资源管理器中打开 tools/ 目录">
                        <svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                        <span id="localDiscoveryPathLabel">tools/</span>
                    </button>
                </div>
                <div class="flex-row gap-2">
                    <button type="button" class="btn-icon" onclick="rescanLocalToolsDirectory()" title="重新扫描本地 tools/ 目录">
                        <svg class="icon icon-sm" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
                    </button>
                    <button type="button" class="btn-icon" onclick="closeModal('toolsDiscoveryModal')" title="关闭">
                        <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                    </button>
                </div>
            </div>

            <div class="discovery-toolbar">
                <span id="localDiscoveryStatsText" class="discovery-stats-text">等待扫描...</span>
                <div class="discovery-toolbar-actions">
                    <label class="discovery-toggle-label">
                        <input id="chkLocalDiscoveryShowManaged" type="checkbox" onchange="toggleLocalDiscoveryShowManaged(this.checked)">
                        <span>显示已纳管目录</span>
                    </label>
                    <span class="discovery-toolbar-sep" aria-hidden="true"></span>
                    <button type="button" class="discovery-link-btn" onclick="toggleLocalDiscoverySelectAll(true)">全选</button>
                    <button type="button" class="discovery-link-btn" onclick="toggleLocalDiscoverySelectAll(false)">清空</button>
                </div>
            </div>

            <div id="localDiscoveryList" class="discovery-list"></div>

            <div class="discovery-modal-footer">
                <span id="localDiscoveryFooterSummary" class="discovery-stats-text">请勾选需要纳入管理的目录</span>
                <div class="flex-row gap-2">
                    <button type="button" class="btn" onclick="closeModal('toolsDiscoveryModal')">取消</button>
                    <button id="btnConfirmImportLocalTools" type="button" class="btn btn-primary" onclick="confirmImportLocalTools()" disabled>确认导入选中项 (0)</button>
                </div>
            </div>
        </div>
    </div>
`;

export function mountAppModalsShell() {
    const host = document.getElementById("appModalsHost");
    if (host && !host.dataset.mounted) {
        host.innerHTML = APP_MODALS_HTML;
        host.dataset.mounted = "1";
    }
}
