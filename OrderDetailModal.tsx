import { useAlert } from '@/components/ui/AlertProvider';
import { useBusiness } from '@/context/BusinessContext';
import api, { orderApi } from '@/services/api';
import { PrinterService } from '@/services/printer';
import { getStatusLabel, getStatusStyle } from '@/utils/order';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
    ActivityIndicator,
    KeyboardAvoidingView,
    Modal,
    Platform,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    TouchableOpacity,
    View,
    useWindowDimensions
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

interface OrderDetailModalProps {
    visible: boolean;
    order: any;
    onClose: () => void;
    onPaid?: () => void;
}


// --- VARIABEL WARNA (ENTERPRISE MODERN PALETTE) ---
const PRIMARY_COLOR = '#6366F1';    // Indigo modern
const PRIMARY_LIGHT = '#EEF2FF';    // Indigo light bg
const PRIMARY_BORDER = '#C7D2FE';   // Indigo border
const SURFACE_COLOR = '#F8FAFC';
const CARD_BG = '#FFFFFF';
const BORDER_COLOR = '#E2E8F0';
const TEXT_PRIMARY = '#0F172A';
const TEXT_SECONDARY = '#64748B';
const TEXT_TERTIARY = '#94A3B8';
const WHITE = '#FFFFFF';
const DANGER_COLOR = '#EF4444';
const DANGER_BG = '#FEF2F2';
const DANGER_BORDER = '#FECACA';
const DANGER_TEXT_DARK = '#7F1D1D';
const SUCCESS_COLOR = '#10B981';
const SUCCESS_BG = '#ECFDF5';
const SUCCESS_BORDER = '#A7F3D0';
const ACCENT_GRADIENT_START = '#6366F1';
const ACCENT_GRADIENT_END = '#8B5CF6';


// --- FUNGSI PARSER ---
const parseCancelReason = (rawNote: string) => {
    if (!rawNote) return { userId: null, userLabel: 'Kasir / Sistem', reason: 'Tidak ada alasan khusus.' };
    const match = rawNote.match(/(?:void|cancel|batal).*?by\s+User\s+(\d+):\s*(.*)/i);
    if (match) return { userId: match[1], userLabel: `Kasir #${match[1]}`, reason: match[2].trim().replace(/\]$/, '') };
    return { userId: null, userLabel: 'Kasir / Sistem', reason: String(rawNote).replace(/^\[|\]$/g, '').trim() };
};

const getDisplayAddon = (val: any): string | null => {
    if (!val) return null;
    let str = typeof val === 'string' ? val.trim() : JSON.stringify(val);
    if (['null', '[]', '""', ''].includes(str.toLowerCase())) return null;
    
    if (str.startsWith('[') && str.endsWith(']')) {
        try {
            const arr = JSON.parse(str);
            return (Array.isArray(arr) && arr.length > 0) ? arr.map((a: any) => typeof a === 'object' ? (a.name || a.modifier_name || '') : a).filter(Boolean).join(', ') : null;
        } catch (e) { return str; }
    }
    if (str.startsWith('{') && str.endsWith('}')) {
        try { const obj = JSON.parse(str); if (obj?.name) return obj.name; } catch(e) {}
    }
    return str.replace(/^["']|["']$/g, ''); 
};


export default function OrderDetailModal({ visible, order, onClose, onPaid }: OrderDetailModalProps) {
    const insets = useSafeAreaInsets();
    const { showAlert } = useAlert(); 
    const business = useBusiness();
    const discounts = business?.discounts || []; 
    const { width } = useWindowDimensions();
    const isTablet = width >= 768; 
    
    const scrollViewRef = useRef<ScrollView>(null);
    
    const [printingRole, setPrintingRole] = useState<'kasir' | 'kitchen' | null>(null);
    
    const [activeAction, setActiveAction] = useState<'none' | 'void' | 'split' | 'pay'>('none');
    const [isLoadingAction, setIsLoadingAction] = useState(false);
    
    const [voidReason, setVoidReason] = useState('');
    const [splitItems, setSplitItems] = useState<Record<string, number>>({});
    const [paymentMethod, setPaymentMethod] = useState<'cash' | 'qris'>('cash');
    const [qrisGenerated, setQrisGenerated] = useState(false);

    const [dynamicQrisUrl, setDynamicQrisUrl] = useState<string | null>(null);
    const [dynamicFinalAmount, setDynamicFinalAmount] = useState<number>(0);
    const [dynamicInvoice, setDynamicInvoice] = useState<string>('');
    const [timeLeft, setTimeLeft] = useState(180);
    const [qrError, setQrError] = useState(false);


    const orderMetrics = useMemo(() => {
        if (!order) return null;
        const rawItems = order.items || order.order_items || [];
        const globalDiscountAmount = parseFloat(order.discount_amount || order.discount || 0);
        
        let matchedDiscount: any = null;

        if (globalDiscountAmount > 0 && discounts.length > 0) {
            matchedDiscount = discounts.find((disc: any) => {
                let calculatedDisc = 0;
                const isCatSpecific = disc.category_id && disc.category_id !== "null" && disc.category_id != 0;
                let eligibleTotal = 0;
                let eligibleQty = 0;

                rawItems.forEach((item: any) => {
                    const price = parseFloat(item.price || 0);
                    const qty = parseInt(item.qty || item.quantity || 1);
                    if (isCatSpecific) {
                        if (item.category_id && String(item.category_id) === String(disc.category_id)) {
                            eligibleQty += qty;
                            eligibleTotal += (price * qty);
                        }
                    } else {
                        eligibleTotal += (price * qty);
                    }
                });

                if (eligibleTotal > 0) {
                    const discValue = Number(disc.value);
                    if (disc.type === 'percentage') {
                        calculatedDisc = eligibleTotal * (discValue / 100);
                    } else {
                        calculatedDisc = isCatSpecific ? (discValue * eligibleQty) : discValue;
                    }
                    calculatedDisc = Math.min(calculatedDisc, eligibleTotal);
                }

                return Math.abs(calculatedDisc - globalDiscountAmount) <= 10; 
            });
        }


        const enrichedItems = rawItems.map((item: any) => {
            const price = parseFloat(item.price || 0);
            const qty = parseInt(item.qty || item.quantity || 1);
            
            let totalLineDiscount = parseFloat(item.discount_amount || item.discount || 0);

            if (totalLineDiscount === 0 && matchedDiscount && globalDiscountAmount > 0) {
                const isCatSpecific = matchedDiscount.category_id && matchedDiscount.category_id !== "null" && matchedDiscount.category_id != 0;
                const discValue = Number(matchedDiscount.value);

                if (isCatSpecific) {
                    if (item.category_id && String(item.category_id) === String(matchedDiscount.category_id)) {
                        totalLineDiscount = matchedDiscount.type === 'percentage' ? ((price * qty) * (discValue / 100)) : (discValue * qty);
                    }
                } else {
                    if (matchedDiscount.type === 'percentage') {
                        totalLineDiscount = (price * qty) * (discValue / 100);
                    }
                }
            }

            return {
                ...item,
                qty: qty, 
                price: price,
                total_line_discount: totalLineDiscount
            };
        });

        const subtotal = enrichedItems.reduce((sum: number, item: any) => sum + (item.price * item.qty), 0);

        const tax = parseFloat(order.tax_amount || 0);
        const discount = globalDiscountAmount;
        const serviceFee = parseFloat(order.service_charge || 0);
        const rawAppFee = parseFloat(order.app_fee || order.application_fee || order.service_fee || 0); 
        const saasFee = Number(business?.saas_settings?.service_fee) || Number(business?.settings?.service_fee) || 0;
        
        const isPending = ['pending'].includes((order.payment_status || order.status || '').toString().toLowerCase());
        const baseAmount = subtotal + serviceFee + tax - discount; 
        const displayFee = isPending ? (paymentMethod === 'qris' ? saasFee : 0) : (paymentMethod === 'qris' ? (rawAppFee > 0 ? rawAppFee : saasFee) : rawAppFee);
        const expectedMinimum = baseAmount + displayFee;
        
        let finalAmount = parseFloat(order.final_amount || 0);
        
        if (paymentMethod === 'qris' && dynamicFinalAmount > 0) {
            finalAmount = Math.max(dynamicFinalAmount, expectedMinimum);
        } else if (isPending || finalAmount < expectedMinimum) {
            finalAmount = expectedMinimum;
        }

        const diffUnik = Math.max(0, finalAmount - expectedMinimum);
        const hasKodeUnik = paymentMethod === 'qris' && diffUnik > 0 && diffUnik < 1000;

        const totalItemQty = enrichedItems.reduce((sum: number, item: any) => sum + item.qty, 0);
        const rawType = (order.order_type || order.type || '').toString().toLowerCase();
        const tableId = order.table_number || order.table_id;
        const isResv = (order.invoice_no || '').toUpperCase().startsWith('RES') || rawType.includes('reserv') || rawType.includes('booking');

        return {
            items: enrichedItems, subtotal, tax, discount, serviceFee, displayFee, expectedMinimum, finalAmount,
            baseAmount, diffUnik, hasKodeUnik,
            canSplit: totalItemQty > 1,
            isPending,
            typeTitle: isResv ? 'Reservasi' : (rawType.includes('dine') || !!tableId ? 'Makan di Tempat' : 'Bawa Pulang'),
            typeIcon: isResv ? 'calendar-outline' : (rawType.includes('dine') || !!tableId ? 'fast-food-outline' : 'bag-handle-outline'),
            tableLabel: !!tableId ? 'MEJA' : 'ANTRIAN',
            tableNumber: !!tableId ? tableId : (order.queue_number || (order.invoice_no || '').slice(-3) || '-'),
            isCancelled: ['cancel', 'canceled', 'cancelled', 'batal', 'void'].includes((order.payment_status || order.status || '').toString().toLowerCase())
        };
    }, [order, paymentMethod, business, dynamicFinalAmount, discounts]);


    const isQrisFocusMode = orderMetrics?.isPending && !!dynamicQrisUrl;
    const currentStatus = (order?.payment_status || order?.status || '').toString().toLowerCase();

    const getDisplayStatus = (statusVal: string) => {
        switch (statusVal) {
            case 'paid': return 'LUNAS'; case 'pending': return 'PENDING';
            case 'cancel': case 'canceled': case 'cancelled': return 'BATAL';
            case 'void': return 'VOID'; case 'expired': return 'EXPIRED';
            default: return getStatusLabel(order)?.toUpperCase() || 'UNKNOWN';
        }
    };

    useEffect(() => {
        if (visible && order) {
            setActiveAction('none'); setVoidReason(''); setSplitItems({}); setPrintingRole(null);
            setTimeLeft(180); setQrError(false);
            setDynamicInvoice(order.invoice_no || ''); 
            
            const orderFinalAmount = parseFloat(order.final_amount || 0);
            setDynamicFinalAmount(orderFinalAmount);
            
            const methodStr = (order.payment_method || '').toString().toUpperCase();
            if (/(QRIS|GOPAY|SHOPEE|DANA|OVO|MIDTRANS)/.test(methodStr)) {
                setPaymentMethod('qris'); 
                setDynamicQrisUrl(order?.payment_data?.qr_url || order?.qr_url || null);
                setQrisGenerated(true);
            } else {
                setPaymentMethod('cash'); 
                setDynamicQrisUrl(null);
                setQrisGenerated(false);
            }
        }
    }, [visible, order]);


    useEffect(() => {
        let intervalStatus: any; let intervalTimer: any;
        if (visible && isQrisFocusMode && dynamicInvoice) {
            intervalTimer = setInterval(() => {
                setTimeLeft(prev => {
                    if (prev <= 1) {
                        clearInterval(intervalTimer); clearInterval(intervalStatus);
                        showAlert({ title: 'Waktu Habis', message: 'Pembayaran QRIS kedaluwarsa. Silakan ubah ke tunai atau batalkan.', type: 'warning' });
                        return 0;
                    }
                    return prev - 1;
                });
            }, 1000);

            intervalStatus = setInterval(async () => {
                try {
                    const res = await api.get(`public/status&invoice=${dynamicInvoice}`);
                    if (res.data?.data?.payment_status === 'paid') {
                        clearInterval(intervalTimer); clearInterval(intervalStatus);
                        showAlert({ title: 'Berhasil', message: 'Pembayaran otomatis diterima!', type: 'success', buttons: [{ text: 'OK', onPress: () => { onClose(); if (onPaid) onPaid(); } }] });
                    }
                } catch (error) {}
            }, 3000);
        }
        return () => { clearInterval(intervalStatus); clearInterval(intervalTimer); };
    }, [visible, isQrisFocusMode, dynamicInvoice]);

    const webViewSource = useMemo(() => {
        if (!dynamicQrisUrl) return null;
        const separator = dynamicQrisUrl.includes('?') ? '&' : '?';
        const finalUrl = `${dynamicQrisUrl}${separator}t=${Date.now()}`;

        return { 
            html: `
                <!DOCTYPE html>
                <html>
                <head>
                    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
                    <style>
                        html, body {
                            margin: 0; padding: 0;
                            width: 100%; height: 100%;
                            display: flex; justify-content: center; align-items: center;
                            background-color: transparent; overflow: hidden;
                        }
                        img {
                            max-width: 100%; max-height: 100%;
                            object-fit: contain;
                        }
                        iframe {
                            width: 100%; height: 100%; border: none;
                        }
                    </style>
                </head>
                <body>
                    <img src="${finalUrl}" onerror="this.style.display='none'; document.getElementById('frame').style.display='block';" />
                    <iframe id="frame" src="${finalUrl}" style="display:none;"></iframe>
                </body>
                </html>
            `
        };
    }, [dynamicQrisUrl]);

    if (!order || !orderMetrics) return null;


    const parsedCancel = parseCancelReason(order.notes || order.void_reason || order.reason || '');
    const allStaff = (business as any)?.employees || (business as any)?.users || (business as any)?.staff || [];
    const cancelEmp = parsedCancel.userId ? allStaff.find((u: any) => String(u.id) === String(parsedCancel.userId)) : null;
    const isSameCashier = String(order.user_id) === String(parsedCancel.userId);
    const currentUser = (business as any)?.user;
    const isCurrentUser = currentUser && String(currentUser.id) === String(parsedCancel.userId);
    const voidUserName = cancelEmp?.name || cancelEmp?.username || (isCurrentUser ? currentUser?.name : null) || (isSameCashier && order.cashier_name ? order.cashier_name : parsedCancel.userLabel);

    const formatPaymentMethod = (method: any) => {
        if (!method) return 'TUNAI'; let str = String(method).toUpperCase();
        if (str.includes('QR POS (MANUAL)')) return 'QRIS MANUAL'; if (str === 'CASH') return 'TUNAI';
        return str;
    };

    const updateSplitQty = (itemId: string, delta: number, maxQty: number) => {
        setSplitItems(prev => {
            const current = prev[itemId] || 0;
            const next = Math.max(0, Math.min(current + delta, maxQty));
            return { ...prev, [itemId]: next };
        });
    };

    const formatIndoDate = (d: string) => { const x = new Date((d||'').replace(' ', 'T')); return isNaN(x.getTime()) ? '-' : `${x.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'][x.getMonth()]} ${x.getFullYear()} • ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };


    const handlePrint = async (role: 'kasir' | 'kitchen') => {
        setPrintingRole(role);
        try { 
            const enrichedOrderPayload = {
                ...order,
                items: orderMetrics.items,
                subtotal: orderMetrics.subtotal,
                discount_amount: orderMetrics.discount,
                final_amount: orderMetrics.finalAmount
            };
            await PrinterService.printReceipt(enrichedOrderPayload, business?.settings || {}, role); 
        } 
        catch (error: any) { 
            console.warn("Print Error Detail:", error);
            const errString = (error?.message || String(error)).toLowerCase();
            let title = "Info Printer";
            let message = `Gagal mencetak ke printer ${role === 'kasir' ? 'Kasir' : 'Dapur'}. Silakan periksa pengaturan printer Anda.`;
            
            if (errString.includes('bluetooth') || errString.includes('disabled') || errString.includes('nyalakan')) {
                title = "Bluetooth Mati";
                message = "Bluetooth HP Anda mati. Silakan hidupkan Bluetooth terlebih dahulu.";
            } else if (errString.includes('connect') || errString.includes('terputus') || errString.includes('not connected') || errString.includes('failed')) {
                title = "Printer Terputus";
                message = `Koneksi printer ${role === 'kasir' ? 'Kasir' : 'Dapur'} terputus. Pastikan printer sudah dinyalakan dan disambungkan.`;
            } else if (errString.includes('paper') || errString.includes('kertas')) {
                message = "Kertas struk habis atau penutup printer terbuka. Cek fisik printer Anda.";
            }
            showAlert({ title, message, type: "warning" }); 
        } 
        finally { setPrintingRole(null); }
    };


    const handleVoid = async () => {
        if (!voidReason.trim()) return showAlert({ title: "Error", message: "Alasan pembatalan wajib diisi.", type: "error" });
        setIsLoadingAction(true);
        try {
            const res = await orderApi.void(order.id, voidReason);
            if (res.data.status) {
                showAlert({ title: "Sukses", message: "Transaksi berhasil dibatalkan.", type: "success" });
                onClose(); if (onPaid) onPaid(); 
            } else showAlert({ title: "Gagal", message: res.data.message || "Gagal membatalkan transaksi.", type: "error" });
        } catch (error: any) { showAlert({ title: "Error", message: error.response?.data?.message || "Terjadi kesalahan.", type: "error" }); } 
        finally { setIsLoadingAction(false); }
    };

    const handleSplitSubmit = async () => {
        const itemsToSplit = Object.entries(splitItems).map(([id, qty]) => ({ id, qty })).filter(i => i.qty > 0);
        if (itemsToSplit.length === 0) return showAlert({ title: "Peringatan", message: "Pilih minimal satu item.", type: "warning" });
        setIsLoadingAction(true);
        try {
            const res = await api.post('pos/split', { original_transaction_id: order.id, items_to_split: itemsToSplit });
            if (res.data.status) {
                showAlert({ title: "Sukses", message: "Berhasil dipisah. Invoice: " + res.data.invoice_no, type: "success" });
                onClose(); if (onPaid) onPaid(); 
            } else showAlert({ title: "Gagal", message: res.data.message || "Gagal memisah tagihan.", type: "error" });
        } catch (error: any) { showAlert({ title: "Error", message: error.response?.data?.message || "Terjadi kesalahan server.", type: "error" }); } 
        finally { setIsLoadingAction(false); }
    };


    const handlePayPending = async () => {
        setIsLoadingAction(true);
        try {
            const res = await orderApi.payPending(order.id, paymentMethod);
            if (res.data.status) {
                if (paymentMethod === 'qris') {
                    if (res.data.new_invoice) setDynamicInvoice(res.data.new_invoice);
                    const exactAmount = res.data?.payment_data?.amount || res.data?.data?.final_amount || res.data?.final_amount || res.data?.amount;
                    if (exactAmount) setDynamicFinalAmount(parseFloat(exactAmount));

                    const newQrUrl = res.data?.payment_data?.qr_url || res.data?.qr_url;
                    if (newQrUrl) {
                        setDynamicQrisUrl(newQrUrl); setTimeLeft(180); setQrError(false); setActiveAction('none'); setQrisGenerated(true);
                    } else showAlert({ title: "Perhatian", message: "Metode diubah, URL QR tidak ditemukan.", type: "warning" });
                } else {
                    showAlert({ title: "Berhasil", message: "Pembayaran berhasil dicatat!", type: "success", buttons: [{ text: 'OK', onPress: () => { setActiveAction('none'); onClose(); if (onPaid) onPaid(); } }] });
                }
            } else showAlert({ title: "Gagal", message: res.data.message || "Gagal mencatat pembayaran.", type: "error" });
        } catch (error: any) { showAlert({ title: "Error", message: "Terjadi kesalahan sistem.", type: "error" }); } 
        finally { setIsLoadingAction(false); }
    };

    const responsiveQrSize = isTablet ? 300 : Math.min(width * 0.7, 280);


    return (
        <Modal visible={visible} animationType={isTablet ? "fade" : "slide"} transparent={true} onRequestClose={onClose}>
            <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={[styles.overlay, isTablet ? styles.overlayTablet : styles.overlayMobile]}>
                
                <View style={[styles.container, isTablet ? styles.containerTablet : styles.containerMobile]}>
                    
                    {/* === HEADER / APP BAR === */}
                    <View style={[styles.appBar, !isTablet && { paddingTop: Math.max(insets.top + 10, 24) }]}>
                        <TouchableOpacity onPress={onClose} style={styles.appBarLeft}>
                            <View style={styles.backBtnCircle}>
                                <Ionicons name={isTablet ? "close" : "arrow-back"} size={20} color={TEXT_PRIMARY} />
                            </View>
                        </TouchableOpacity>
                        
                        <View style={styles.appBarCenter}>
                            <Text style={styles.appBarTitle} numberOfLines={1}>{isQrisFocusMode ? 'Pembayaran QRIS' : 'Detail Pesanan'}</Text>
                            {!isQrisFocusMode && <Text style={styles.appBarSubtitle}>{dynamicInvoice}</Text>}
                        </View>
                        
                        <View style={styles.appBarRight}>
                            <TouchableOpacity onPress={() => handlePrint('kitchen')} style={styles.printBtn} disabled={!!printingRole}>
                                {printingRole === 'kitchen' ? <ActivityIndicator size="small" color={PRIMARY_COLOR} /> : <Ionicons name="restaurant-outline" size={17} color={PRIMARY_COLOR} />}
                            </TouchableOpacity>
                            <TouchableOpacity onPress={() => handlePrint('kasir')} style={styles.printBtn} disabled={!!printingRole}>
                                {printingRole === 'kasir' ? <ActivityIndicator size="small" color={PRIMARY_COLOR} /> : <Ionicons name="receipt-outline" size={17} color={PRIMARY_COLOR} />}
                            </TouchableOpacity>
                        </View>
                    </View>


                    {/* === SCROLLABLE CONTENT === */}
                    <ScrollView style={styles.content} showsVerticalScrollIndicator={false} contentContainerStyle={[styles.scrollContent, { paddingBottom: Math.max(insets.bottom, 100) }]} keyboardShouldPersistTaps="handled">
                        {isQrisFocusMode ? (
                            <View style={[styles.qrisContentLayout, isTablet ? styles.qrisContentTablet : styles.qrisContentMobile]}>
                                
                                <View style={isTablet ? styles.qrisTabletLeft : styles.qrisMobileTop}>
                                    <View style={[styles.qrisHeaderPro, isTablet && { justifyContent: 'flex-start' }]}>
                                        <View style={styles.qrisHeaderLeft}>
                                            <View style={styles.qrisIconBox}>
                                                <Ionicons name="qr-code-outline" size={24} color={PRIMARY_COLOR} />
                                            </View>
                                            <View>
                                                <Text style={styles.qrisTitlePro}>Scan & Bayar</Text>
                                                <Text style={styles.qrisSubtitlePro}>Gunakan e-Wallet / M-Banking</Text>
                                            </View>
                                        </View>
                                    </View>

                                    <View style={styles.qrisTotalBoxPro}>
                                        <Text style={styles.qrisTotalLabelPro}>Total Tagihan</Text>
                                        <Text style={styles.qrisTotalValuePro}>
                                            Rp {orderMetrics.finalAmount.toLocaleString('id-ID')}
                                        </Text>
                                        <Text style={styles.qrisInvoiceSubPro}>INV: {dynamicInvoice}</Text>
                                    </View>

                                    {isTablet && (
                                        <View style={styles.qrisFooterPro}>
                                            <View style={[styles.timerRowPro, {justifyContent: 'flex-start'}]}>
                                                <View style={styles.timerIconCircle}>
                                                    <Ionicons name="time-outline" size={14} color={PRIMARY_COLOR} />
                                                </View>
                                                <Text style={styles.timerTextPro}>Sisa Waktu: <Text style={styles.timerValueHighlight}>{Math.floor(timeLeft / 60)}:{String(timeLeft % 60).padStart(2, '0')}</Text></Text>
                                            </View>
                                            <View style={[styles.statusPillPro, { alignSelf: 'flex-start' }]}>
                                                <ActivityIndicator size="small" color={PRIMARY_COLOR} />
                                                <Text style={styles.statusTextPro}>Menunggu konfirmasi pembayaran...</Text>
                                            </View>
                                            <TouchableOpacity style={[styles.btnChangeMethodPro, { alignSelf: 'flex-start', paddingHorizontal: 20 }]} onPress={() => {setDynamicQrisUrl(null); setActiveAction('pay');}}>
                                                <Ionicons name="swap-horizontal" size={16} color={TEXT_SECONDARY} style={{marginRight: 6}} />
                                                <Text style={styles.btnChangeMethodTextPro}>Ubah ke Uang Tunai</Text>
                                            </TouchableOpacity>
                                        </View>
                                    )}
                                </View>


                                <View style={isTablet ? styles.qrisTabletRight : styles.qrisMobileMiddle}>
                                    <View style={[styles.qrContainerPro, { width: responsiveQrSize }]}>
                                        {webViewSource ? (
                                            qrError ? (
                                                <View style={styles.qrErrorBox}>
                                                    <Ionicons name="wifi" size={36} color={DANGER_COLOR} />
                                                    <Text style={styles.qrErrorText}>Koneksi Terputus</Text>
                                                    <Text style={styles.qrErrorSub}>Gagal memuat gambar QRIS</Text>
                                                </View>
                                            ) : (
                                                <View style={styles.qrWebViewWrapperPro}>
                                                    <WebView 
                                                        originWhitelist={['*']}
                                                        source={webViewSource}
                                                        style={styles.qrWebView}
                                                        scrollEnabled={false}
                                                        bounces={false}
                                                        showsVerticalScrollIndicator={false}
                                                        showsHorizontalScrollIndicator={false}
                                                        onError={() => setQrError(true)}
                                                    />
                                                </View>
                                            )
                                        ) : (
                                            <ActivityIndicator size="large" color={PRIMARY_COLOR} />
                                        )}
                                    </View>
                                </View>

                                {!isTablet && (
                                    <View style={styles.qrisFooterPro}>
                                        <View style={styles.timerRowPro}>
                                            <View style={styles.timerIconCircle}>
                                                <Ionicons name="time-outline" size={14} color={PRIMARY_COLOR} />
                                            </View>
                                            <Text style={styles.timerTextPro}>Sisa Waktu: <Text style={styles.timerValueHighlight}>{Math.floor(timeLeft / 60)}:{String(timeLeft % 60).padStart(2, '0')}</Text></Text>
                                        </View>
                                        <View style={styles.statusPillPro}>
                                            <ActivityIndicator size="small" color={PRIMARY_COLOR} />
                                            <Text style={styles.statusTextPro}>Menunggu konfirmasi...</Text>
                                        </View>
                                        
                                        <TouchableOpacity style={styles.btnChangeMethodPro} onPress={() => {setDynamicQrisUrl(null); setActiveAction('pay');}}>
                                            <Ionicons name="swap-horizontal" size={16} color={TEXT_SECONDARY} style={{marginRight: 6}} />
                                            <Text style={styles.btnChangeMethodTextPro}>Ubah ke Uang Tunai</Text>
                                        </TouchableOpacity>
                                    </View>
                                )}
                                
                            </View>


                        ) : (
                            <View style={isTablet ? styles.tabletContentRow : styles.mobileContentCol}>
                                {/* === LEFT COLUMN: ORDER INFO === */}
                                <View style={isTablet ? styles.tabletLeftCol : null}>
                                    <View style={styles.card}>
                                        {/* Status Header */}
                                        <View style={styles.cardHeader}>
                                            <View style={styles.headerTitleRow}>
                                                <View style={styles.invoiceBadge}>
                                                    <Ionicons name="document-text" size={12} color={PRIMARY_COLOR} style={{ marginRight: 6 }} />
                                                    <Text style={styles.invoiceText}>{dynamicInvoice}</Text>
                                                </View>
                                                <View style={[styles.statusBadgePill, getStatusStyle(order)?.container]}>
                                                    <Text style={[styles.statusPillText, getStatusStyle(order)?.text]}>{getDisplayStatus(currentStatus)}</Text>
                                                </View>
                                            </View>
                                            <View style={styles.dateRow}>
                                                <Ionicons name="calendar-outline" size={12} color={TEXT_TERTIARY} style={{ marginRight: 6 }} />
                                                <Text style={styles.dateText}>{formatIndoDate(order?.created_at)}</Text>
                                            </View>
                                        </View>

                                        {/* Order Type Banner */}
                                        <View style={styles.typeSection}>
                                            <View style={styles.typeLeft}>
                                                <View style={styles.typeIconBox}>
                                                    <Ionicons name={orderMetrics.typeIcon as any} size={18} color="#FFFFFF" />
                                                </View>
                                                <View>
                                                    <Text style={styles.typeTitle}>{orderMetrics.typeTitle}</Text>
                                                    <Text style={styles.typeSubtitle}>{orderMetrics.tableLabel}</Text>
                                                </View>
                                            </View>
                                            <View style={styles.tableBadge}>
                                                <Text style={styles.tableNumber}>{orderMetrics.tableNumber}</Text>
                                            </View>
                                        </View>


                                        {/* Customer Info */}
                                        <View style={styles.customerInfo}>
                                            <View style={styles.infoRow}>
                                                <View style={styles.infoLabelRow}>
                                                    <Ionicons name="person-outline" size={14} color={TEXT_TERTIARY} style={{ marginRight: 8 }} />
                                                    <Text style={styles.infoLabel}>Pelanggan</Text>
                                                </View>
                                                <Text style={styles.infoValue}>{order?.customer_name || order?.final_customer_name || 'Walk-in'}</Text>
                                            </View>
                                            {(order?.customer_phone || order?.phone) && (
                                                <View style={styles.infoRow}>
                                                    <View style={styles.infoLabelRow}>
                                                        <Ionicons name="call-outline" size={14} color={TEXT_TERTIARY} style={{ marginRight: 8 }} />
                                                        <Text style={styles.infoLabel}>Telepon</Text>
                                                    </View>
                                                    <Text style={styles.infoValue}>{order?.customer_phone || order?.phone}</Text>
                                                </View>
                                            )}
                                            <View style={styles.infoRow}>
                                                <View style={styles.infoLabelRow}>
                                                    <Ionicons name="card-outline" size={14} color={TEXT_TERTIARY} style={{ marginRight: 8 }} />
                                                    <Text style={styles.infoLabel}>Pembayaran</Text>
                                                </View>
                                                <View style={[styles.paymentMethodChip, { backgroundColor: formatPaymentMethod(order?.payment_method).includes('QRIS') ? '#EEF2FF' : SUCCESS_BG, borderColor: formatPaymentMethod(order?.payment_method).includes('QRIS') ? PRIMARY_BORDER : SUCCESS_BORDER }]}>
                                                    <Text style={[styles.paymentMethodText, { color: formatPaymentMethod(order?.payment_method).includes('QRIS') ? PRIMARY_COLOR : SUCCESS_COLOR }]}>{formatPaymentMethod(order?.payment_method)}</Text>
                                                </View>
                                            </View>
                                            
                                            {orderMetrics.isCancelled && (
                                                <View style={styles.cancelAlertBox}>
                                                    <View style={styles.cancelAlertHeader}>
                                                        <View style={styles.cancelIconCircle}>
                                                            <Ionicons name="close-circle" size={14} color={DANGER_COLOR} />
                                                        </View>
                                                        <Text style={styles.cancelAlertTitle}>Informasi Pembatalan</Text>
                                                    </View>
                                                    <View style={styles.cancelAlertBody}>
                                                        <View style={styles.cancelAlertRow}>
                                                            <Text style={styles.cancelAlertLabel}>Dibatalkan oleh</Text>
                                                            <Text style={styles.cancelAlertValue}>{voidUserName}</Text>
                                                        </View>
                                                        <View style={styles.cancelAlertRow}>
                                                            <Text style={styles.cancelAlertLabel}>Alasan</Text>
                                                            <Text style={[styles.cancelAlertValue, { fontStyle: 'italic' }]}>"{parsedCancel.reason}"</Text>
                                                        </View>
                                                    </View>
                                                </View>
                                            )}
                                        </View>
                                    </View>
                                </View>


                                {/* === RIGHT COLUMN: ITEMS & SUMMARY === */}
                                <View style={isTablet ? styles.tabletRightCol : null}>
                                    <View style={styles.card}>
                                        <View style={styles.sectionHeader}>
                                            <View style={styles.titleIndicator} />
                                            <Text style={styles.sectionTitle}>Rincian Pesanan</Text>
                                            <View style={styles.itemCountBadge}>
                                                <Text style={styles.itemCountText}>{orderMetrics.items.length} item</Text>
                                            </View>
                                        </View>
                                        <View style={styles.itemsContainer}>
                                            {orderMetrics.items.length > 0 ? orderMetrics.items.map((item: any, index: number) => {
                                                const varDisplay = getDisplayAddon(item.variant_name || item.variant);
                                                const modDisplay = getDisplayAddon(item.modifiers_name || item.topping_name || item.modifiers || item.topping);
                                                const noteDisplay = getDisplayAddon(item.note);

                                                const qty = parseInt(item.qty || item.quantity || 1);
                                                const unitOriginalPrice = parseFloat(item.price || 0) + parseFloat(item.variant_price || 0) + parseFloat(item.topping_price || 0);
                                                const totalOriginalPrice = unitOriginalPrice * qty;
                                                
                                                const totalLineDiscount = parseFloat(item.total_line_discount || 0);
                                                const totalFinalLinePrice = totalOriginalPrice - totalLineDiscount;
                                                const hasDiscount = totalLineDiscount > 0;

                                                return (
                                                    <View key={index} style={{ width: '100%' }}>
                                                        <View style={styles.itemRow}>
                                                            <View style={styles.qtyBubble}>
                                                                <Text style={styles.qtyText}>{qty}</Text>
                                                                <Text style={styles.qtyXLabel}>x</Text>
                                                            </View>
                                                            <View style={styles.itemDetails}>
                                                                <View style={styles.itemDetailsHeaderRow}>
                                                                    <View style={styles.itemDetailsLeft}>
                                                                        <Text style={styles.itemName}>{item.name}</Text>
                                                                        
                                                                        {hasDiscount && (
                                                                            <View style={styles.promoTagPill}>
                                                                                <Ionicons name="pricetag" size={10} color={PRIMARY_COLOR} style={{ marginRight: 4 }} />
                                                                                <Text style={styles.promoTagText}>
                                                                                    Hemat Rp {totalLineDiscount.toLocaleString('id-ID')}
                                                                                </Text>
                                                                            </View>
                                                                        )}
                                                                        
                                                                        {varDisplay && <Text style={styles.itemMeta}><Ionicons name="color-palette-outline" size={11} color={TEXT_TERTIARY} /> {varDisplay}</Text>}
                                                                        {modDisplay && <Text style={styles.itemMeta}><Ionicons name="add-circle-outline" size={11} color={TEXT_TERTIARY} /> {modDisplay}</Text>}
                                                                        {noteDisplay && <View style={styles.itemNoteBox}><Ionicons name="chatbubble-outline" size={10} color={TEXT_TERTIARY} style={{marginRight: 4}} /><Text style={styles.itemNote}>"{noteDisplay}"</Text></View>}
                                                                    </View>
                                                                    
                                                                    <View style={styles.priceContainer}>
                                                                        {hasDiscount ? (
                                                                            <View style={styles.discountWrap}>
                                                                                <Text style={styles.originalPriceStrike}>
                                                                                    Rp {totalOriginalPrice.toLocaleString('id-ID')}
                                                                                </Text>
                                                                                <Text style={styles.finalDiscountPrice}>
                                                                                    Rp {totalFinalLinePrice.toLocaleString('id-ID')}
                                                                                </Text>
                                                                            </View>
                                                                        ) : (
                                                                            <Text style={styles.itemPrice}>Rp {totalOriginalPrice.toLocaleString('id-ID')}</Text>
                                                                        )}
                                                                    </View>
                                                                </View>
                                                            </View>
                                                        </View>
                                                        {index !== orderMetrics.items.length - 1 && <View style={styles.dashedLine} />}
                                                    </View>
                                                );
                                            }) : <Text style={styles.emptyText}>Tidak ada rincian item.</Text>}
                                        </View>


                                        {/* Summary */}
                                        <View style={styles.summaryDivider} />
                                        <View style={styles.summaryContainer}>
                                            <View style={styles.feeRow}><Text style={styles.feeLabel}>Subtotal</Text><Text style={styles.feeValue}>Rp {orderMetrics.subtotal.toLocaleString('id-ID')}</Text></View>
                                            {orderMetrics.serviceFee > 0 && <View style={styles.feeRow}><Text style={styles.feeLabel}>Service Fee</Text><Text style={styles.feeValue}>Rp {orderMetrics.serviceFee.toLocaleString('id-ID')}</Text></View>}
                                            {orderMetrics.tax > 0 && <View style={styles.feeRow}><Text style={styles.feeLabel}>Pajak Resto</Text><Text style={styles.feeValue}>Rp {orderMetrics.tax.toLocaleString('id-ID')}</Text></View>}
                                            {orderMetrics.discount > 0 && (
                                                <View style={styles.feeRow}>
                                                    <View style={{flexDirection: 'row', alignItems: 'center'}}>
                                                        <Ionicons name="pricetag-outline" size={13} color={SUCCESS_COLOR} style={{marginRight: 4}} />
                                                        <Text style={[styles.feeLabel, {color: SUCCESS_COLOR}]}>Diskon</Text>
                                                    </View>
                                                    <Text style={[styles.feeValue, { color: SUCCESS_COLOR }]}>- Rp {orderMetrics.discount.toLocaleString('id-ID')}</Text>
                                                </View>
                                            )}
                                            {orderMetrics.displayFee > 0 && <View style={styles.feeRow}><Text style={styles.feeLabel}>Biaya Layanan</Text><Text style={styles.feeValue}>Rp {orderMetrics.displayFee.toLocaleString('id-ID')}</Text></View>}
                                            
                                            {orderMetrics.hasKodeUnik && (
                                                <View style={styles.feeRow}>
                                                    <Text style={styles.feeLabel}>Kode Unik</Text>
                                                    <Text style={[styles.feeValue, { color: PRIMARY_COLOR }]}>+ Rp {orderMetrics.diffUnik.toLocaleString('id-ID')}</Text>
                                                </View>
                                            )}

                                            <View style={styles.grandTotalBox}>
                                                <View>
                                                    <Text style={styles.grandTotalLabel}>Total Bayar</Text>
                                                    <Text style={styles.grandTotalSub}>Termasuk semua biaya</Text>
                                                </View>
                                                <Text style={styles.grandTotalValue}>Rp {orderMetrics.finalAmount.toLocaleString('id-ID')}</Text>
                                            </View>
                                        </View>
                                    </View>
                                </View>
                            </View>
                        )}
                    </ScrollView>


                    {/* === STICKY FOOTER (PENDING ONLY) === */}
                    {(!isQrisFocusMode && orderMetrics.isPending) && (
                        <View style={[styles.stickyFooter, { paddingBottom: Math.max(insets.bottom, 16) }]}>
                            <View style={{ flexDirection: 'row', gap: 12, width: '100%' }}>
                                <TouchableOpacity style={[styles.btn, styles.btnOutlineDanger, orderMetrics.canSplit ? {flex: 0.8} : {flex: 1}]} onPress={() => setActiveAction('void')}>
                                    <Ionicons name="trash-outline" size={18} color={DANGER_COLOR} style={!orderMetrics.canSplit ? {marginRight: 6} : {}} />
                                    {!orderMetrics.canSplit && <Text style={styles.btnTextDanger}>Batal</Text>}
                                </TouchableOpacity>
                                {orderMetrics.canSplit && (
                                    <TouchableOpacity style={[styles.btn, styles.btnOutlineBlue, {flex: 0.8}]} onPress={() => { setSplitItems({}); setActiveAction('split'); }}>
                                        <Ionicons name="cut-outline" size={18} color={PRIMARY_COLOR} />
                                    </TouchableOpacity>
                                )}
                                <TouchableOpacity style={[styles.btn, styles.btnPrimary, { flex: orderMetrics.canSplit ? 2 : 1.5 }]} onPress={() => { setPaymentMethod('cash'); setActiveAction('pay'); }}>
                                    <Ionicons name="wallet-outline" size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
                                    <Text style={styles.btnTextLight}>Terima Pembayaran</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    )}


                    {/* === ACTION MODALS (VOID / SPLIT / PAY) === */}
                    {activeAction !== 'none' && (
                        <View style={styles.overlayBackdrop}>
                            <View style={[styles.actionModalCard, activeAction === 'split' && { maxHeight: '85%' }]}>
                                
                                <View style={styles.modalHeaderRow}>
                                    <View style={{flexDirection: 'row', alignItems: 'center'}}>
                                        <View style={[styles.modalIconCircle, activeAction === 'void' && {backgroundColor: DANGER_BG}, activeAction === 'split' && {backgroundColor: PRIMARY_LIGHT}, activeAction === 'pay' && {backgroundColor: PRIMARY_LIGHT}]}>
                                            <Ionicons name={activeAction === 'void' ? 'trash' : activeAction === 'split' ? 'cut' : 'wallet'} size={18} color={activeAction === 'void' ? DANGER_COLOR : PRIMARY_COLOR} />
                                        </View>
                                        <View style={{marginLeft: 12}}>
                                            <Text style={[styles.formTitle, activeAction === 'void' && {color: DANGER_COLOR}]}>
                                                {activeAction === 'void' ? 'Batalkan Transaksi' : activeAction === 'split' ? 'Split Bill' : 'Pembayaran'}
                                            </Text>
                                            <Text style={styles.formModalSub}>
                                                {activeAction === 'void' ? 'Pastikan data sudah benar' : activeAction === 'split' ? 'Pisahkan item ke nota baru' : 'Pilih metode pembayaran'}
                                            </Text>
                                        </View>
                                    </View>
                                    <TouchableOpacity onPress={() => setActiveAction('none')} style={styles.closeModalBtn}>
                                        <Ionicons name="close" size={18} color={TEXT_SECONDARY} />
                                    </TouchableOpacity>
                                </View>

                                
                                {activeAction === 'void' && (
                                    <>
                                        <View style={styles.warningBox}>
                                            <Ionicons name="alert-circle" size={18} color="#B91C1C" />
                                            <Text style={styles.warningText}>Pesanan yang sudah dibatalkan tidak dapat dikembalikan.</Text>
                                        </View>
                                        <Text style={styles.inputLabel}>Alasan Pembatalan <Text style={{color: DANGER_COLOR}}>*</Text></Text>
                                        <TextInput style={styles.inputArea} placeholder="Ketik alasan pembatalan di sini..." placeholderTextColor={TEXT_TERTIARY} value={voidReason} onChangeText={setVoidReason} multiline autoFocus={true} />
                                        <View style={styles.actionRow}>
                                            <TouchableOpacity style={[styles.btn, styles.btnLight]} onPress={() => setActiveAction('none')}><Text style={styles.btnTextDark}>Kembali</Text></TouchableOpacity>
                                            <TouchableOpacity style={[styles.btn, styles.btnDanger, { flex: 1.5 }]} onPress={handleVoid} disabled={isLoadingAction}>
                                                {isLoadingAction ? <ActivityIndicator color="#fff" /> : <><Ionicons name="checkmark-circle" size={16} color="#fff" style={{marginRight: 6}} /><Text style={styles.btnTextLight}>Konfirmasi Batal</Text></>}
                                            </TouchableOpacity>
                                        </View>
                                    </>
                                )}

                                {activeAction === 'split' && (
                                    <>
                                        <Text style={styles.formSubtitle}>Atur jumlah item untuk dipindah ke nota baru.</Text>
                                        <ScrollView style={{ marginBottom: 20 }} showsVerticalScrollIndicator={false}>
                                            {orderMetrics.items.map((item: any, index: number) => {
                                                const maxQty = parseInt(item.qty) || 1; const current = splitItems[item.id] || 0; const vDisplay = getDisplayAddon(item.variant_name || item.variant);
                                                return (
                                                    <View key={index} style={styles.splitItemRow}>
                                                        <View style={{flex: 1, paddingRight: 10}}>
                                                            <Text style={styles.itemName}>{item.name}</Text>
                                                            {vDisplay && <Text style={{fontSize: 11, color: TEXT_SECONDARY, marginTop: 2}}>Var: {vDisplay}</Text>}
                                                            <Text style={[styles.itemMeta, {marginTop: 4}]}>Maks: {maxQty}</Text>
                                                        </View>
                                                        <View style={styles.splitControlBox}>
                                                            <TouchableOpacity onPress={() => updateSplitQty(item.id, -1, maxQty)} style={[styles.splitCtrlBtn, {backgroundColor: DANGER_BG}]}><Ionicons name="remove" size={16} color={DANGER_COLOR} /></TouchableOpacity>
                                                            <Text style={styles.splitQtyText}>{current}</Text>
                                                            <TouchableOpacity onPress={() => updateSplitQty(item.id, 1, maxQty)} style={[styles.splitCtrlBtn, {backgroundColor: SUCCESS_BG}]}><Ionicons name="add" size={16} color={SUCCESS_COLOR} /></TouchableOpacity>
                                                        </View>
                                                    </View>
                                                )
                                            })}
                                        </ScrollView>
                                        <View style={styles.actionRow}>
                                            <TouchableOpacity style={[styles.btn, styles.btnLight]} onPress={() => setActiveAction('none')}><Text style={styles.btnTextDark}>Batal</Text></TouchableOpacity>
                                            <TouchableOpacity style={[styles.btn, styles.btnPrimary, {flex: 1.5}]} onPress={handleSplitSubmit} disabled={isLoadingAction}>{isLoadingAction ? <ActivityIndicator color="#fff" /> : <><Ionicons name="checkmark-circle" size={16} color="#fff" style={{marginRight: 6}} /><Text style={styles.btnTextLight}>Proses Split</Text></>}</TouchableOpacity>
                                        </View>
                                    </>
                                )}


                                {activeAction === 'pay' && (
                                    <>
                                        <Text style={styles.formSubtitle}>Pilih metode untuk tagihan <Text style={{fontWeight: '800', color: TEXT_PRIMARY}}>Rp {orderMetrics.finalAmount.toLocaleString('id-ID')}</Text></Text>
                                        <View style={styles.segmentedContainer}>
                                            {['cash', 'qris'].map((m) => {
                                                const isQrisDisabled = m === 'qris' && qrisGenerated;
                                                return (
                                                    <TouchableOpacity key={m} style={[styles.segmentBtn, paymentMethod === m && styles.segmentBtnActive, isQrisDisabled && { opacity: 0.5 }]} onPress={() => { if (isQrisDisabled) { showAlert({title: "QRIS Aktif", message: "Gunakan Tunai atau batalkan pesanan.", type: "warning"}); return; } setPaymentMethod(m as any); }} activeOpacity={isQrisDisabled ? 1 : 0.7}>
                                                        <Ionicons name={m === 'cash' ? 'cash' : 'qr-code'} size={16} color={paymentMethod === m ? '#FFFFFF' : (isQrisDisabled ? TEXT_TERTIARY : TEXT_SECONDARY)} style={{marginRight: 8}} />
                                                        <Text style={[styles.segmentText, paymentMethod === m && styles.segmentTextActive, isQrisDisabled && { color: TEXT_TERTIARY }]}>{m === 'cash' ? 'Uang Tunai' : 'QRIS'}</Text>
                                                    </TouchableOpacity>
                                                );
                                            })}
                                        </View>
                                        
                                        <View style={styles.paymentBreakdownBox}>
                                            <View style={styles.paymentBreakdownRow}><Text style={styles.paymentBreakdownLabel}>Subtotal Pesanan</Text><Text style={styles.paymentBreakdownValue}>Rp {orderMetrics.baseAmount.toLocaleString('id-ID')}</Text></View>
                                            <View style={styles.paymentBreakdownRow}><Text style={styles.paymentBreakdownLabel}>Biaya Layanan ({paymentMethod === 'qris' ? 'QRIS' : 'Tunai'})</Text><Text style={styles.paymentBreakdownValue}>+ Rp {orderMetrics.displayFee.toLocaleString('id-ID')}</Text></View>
                                            
                                            {orderMetrics.hasKodeUnik && (
                                                <View style={styles.paymentBreakdownRow}>
                                                    <Text style={styles.paymentBreakdownLabel}>Kode Unik</Text>
                                                    <Text style={styles.paymentBreakdownValue}>+ Rp {orderMetrics.diffUnik.toLocaleString('id-ID')}</Text>
                                                </View>
                                            )}
                                            
                                            <View style={styles.paymentBreakdownDivider} />
                                            <View style={styles.paymentBreakdownRow}>
                                                <Text style={styles.paymentBreakdownTotalLabel}>Total Akhir</Text>
                                                <Text style={styles.paymentBreakdownTotalValue}>Rp {orderMetrics.finalAmount.toLocaleString('id-ID')}</Text>
                                            </View>
                                        </View>
                                        <View style={styles.actionRow}>
                                            <TouchableOpacity style={[styles.btn, styles.btnLight]} onPress={() => setActiveAction('none')}><Text style={styles.btnTextDark}>Kembali</Text></TouchableOpacity>
                                            <TouchableOpacity style={[styles.btn, styles.btnPrimary, { flex: 1.5 }]} onPress={handlePayPending} disabled={isLoadingAction}>
                                                {isLoadingAction ? <ActivityIndicator color="#fff" /> : <View style={{flexDirection: 'row', alignItems: 'center'}}><Ionicons name={paymentMethod === 'qris' ? 'qr-code' : 'checkmark-circle'} size={16} color="#FFFFFF" style={{ marginRight: 6 }} /><Text style={styles.btnTextLight}>{paymentMethod === 'qris' ? 'Buat QRIS' : 'Konfirmasi'}</Text></View>}
                                            </TouchableOpacity>
                                        </View>
                                    </>
                                )}
                            </View>
                        </View>
                    )}

                </View>
            </KeyboardAvoidingView>
        </Modal>
    );
}


const styles = StyleSheet.create({
    // === OVERLAY & CONTAINER ===
    overlay: { flex: 1 }, 
    overlayTablet: { backgroundColor: 'rgba(15, 23, 42, 0.7)', justifyContent: 'center', alignItems: 'center', paddingVertical: 24 },
    overlayMobile: { backgroundColor: SURFACE_COLOR },
    container: { backgroundColor: SURFACE_COLOR, overflow: 'hidden', flexShrink: 1, position: 'relative' }, 
    containerTablet: { width: 880, maxWidth: '95%', borderRadius: 28, shadowColor: '#0F172A', shadowOffset: { width: 0, height: 24 }, shadowOpacity: 0.18, shadowRadius: 48, elevation: 28 },
    containerMobile: { flex: 1, width: '100%' },
    
    // === APP BAR ===
    appBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: CARD_BG, paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: BORDER_COLOR, zIndex: 10 },
    appBarLeft: { width: 44, height: 44, justifyContent: 'center', alignItems: 'flex-start' },
    backBtnCircle: { width: 36, height: 36, borderRadius: 12, backgroundColor: SURFACE_COLOR, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: BORDER_COLOR },
    appBarCenter: { flex: 1, alignItems: 'center' },
    appBarTitle: { fontSize: 16, fontWeight: '800', color: TEXT_PRIMARY, letterSpacing: -0.3 },
    appBarSubtitle: { fontSize: 11, color: TEXT_TERTIARY, fontWeight: '600', marginTop: 2 },
    appBarRight: { width: 88, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 8 },
    printBtn: { width: 36, height: 36, borderRadius: 12, backgroundColor: PRIMARY_LIGHT, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: PRIMARY_BORDER },
    
    // === CONTENT LAYOUT ===
    content: { flexShrink: 1, width: '100%' }, 
    scrollContent: { padding: 16, flexGrow: 1 },
    tabletContentRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 16 },
    mobileContentCol: { flexDirection: 'column', gap: 16 },
    tabletLeftCol: { flex: 1 },
    tabletRightCol: { flex: 1.3 },

    
    // === CARD ===
    card: { backgroundColor: CARD_BG, borderRadius: 20, padding: 24, borderWidth: 1, borderColor: BORDER_COLOR, shadowColor: '#94A3B8', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.04, shadowRadius: 8, elevation: 1 },
    cardHeader: { marginBottom: 20, paddingBottom: 16, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
    headerTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
    invoiceBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: PRIMARY_LIGHT, borderWidth: 1, borderColor: PRIMARY_BORDER, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10 },
    invoiceText: { fontSize: 12, fontWeight: '800', color: PRIMARY_COLOR, letterSpacing: 0.3 },
    dateRow: { flexDirection: 'row', alignItems: 'center' },
    dateText: { fontSize: 12, color: TEXT_TERTIARY, fontWeight: '500' },
    statusBadgePill: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 8, backgroundColor: '#D1FAE5' },
    statusPillText: { fontSize: 10, fontWeight: '800', color: '#059669', textTransform: 'uppercase', letterSpacing: 0.6 },
    
    // === TYPE SECTION (BANNER) ===
    typeSection: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: PRIMARY_COLOR, padding: 16, borderRadius: 16, marginBottom: 20, shadowColor: PRIMARY_COLOR, shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.3, shadowRadius: 16, elevation: 5 },
    typeLeft: { flexDirection: 'row', alignItems: 'center' },
    typeIconBox: { width: 40, height: 40, borderRadius: 12, backgroundColor: 'rgba(255, 255, 255, 0.2)', justifyContent: 'center', alignItems: 'center', marginRight: 12 },
    typeTitle: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
    typeSubtitle: { color: 'rgba(255,255,255,0.7)', fontSize: 10, fontWeight: '600', marginTop: 2, textTransform: 'uppercase', letterSpacing: 0.5 },
    tableBadge: { alignItems: 'center', justifyContent: 'center', width: 48, height: 48, borderRadius: 14, backgroundColor: 'rgba(255, 255, 255, 0.2)', borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.3)' },
    tableNumber: { color: '#FFFFFF', fontSize: 18, fontWeight: '900' },

    
    // === CUSTOMER INFO ===
    customerInfo: { gap: 14 },
    infoRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    infoLabelRow: { flexDirection: 'row', alignItems: 'center' },
    infoLabel: { fontSize: 13, color: TEXT_SECONDARY, fontWeight: '500' },
    infoValue: { fontSize: 13, color: TEXT_PRIMARY, fontWeight: '700' },
    paymentMethodChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, borderWidth: 1 },
    paymentMethodText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.3 },
    
    // === CANCEL ALERT ===
    cancelAlertBox: { marginTop: 8, backgroundColor: DANGER_BG, borderRadius: 14, borderWidth: 1, borderColor: DANGER_BORDER, padding: 14, overflow: 'hidden' },
    cancelAlertHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 10, gap: 8 },
    cancelIconCircle: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#FEE2E2', justifyContent: 'center', alignItems: 'center' },
    cancelAlertTitle: { fontSize: 12, fontWeight: '800', color: DANGER_COLOR },
    cancelAlertBody: { gap: 6, paddingLeft: 4 },
    cancelAlertRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
    cancelAlertLabel: { fontSize: 11, color: '#991B1B', fontWeight: '500', flex: 1 },
    cancelAlertValue: { fontSize: 11, fontWeight: '700', color: DANGER_TEXT_DARK, flex: 1.5, textAlign: 'right' },

    // === SECTION HEADER ===
    sectionHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 20 },
    titleIndicator: { width: 4, height: 18, backgroundColor: PRIMARY_COLOR, marginRight: 10, borderRadius: 2 },
    sectionTitle: { fontSize: 16, fontWeight: '800', color: TEXT_PRIMARY, flex: 1 },
    itemCountBadge: { backgroundColor: SURFACE_COLOR, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: BORDER_COLOR },
    itemCountText: { fontSize: 11, fontWeight: '700', color: TEXT_SECONDARY },

    
    // === ITEMS ===
    itemsContainer: { gap: 16 },
    itemRow: { flexDirection: 'row', alignItems: 'flex-start' },
    qtyBubble: { backgroundColor: PRIMARY_LIGHT, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 8, marginRight: 12, minWidth: 38, alignItems: 'center', borderWidth: 1, borderColor: PRIMARY_BORDER },
    qtyText: { fontSize: 14, fontWeight: '900', color: PRIMARY_COLOR },
    qtyXLabel: { fontSize: 9, fontWeight: '600', color: TEXT_TERTIARY, marginTop: 1 },
    
    itemDetails: { flex: 1, paddingRight: 4 },
    itemDetailsHeaderRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
    itemDetailsLeft: { flex: 1, paddingRight: 8 },
    itemName: { fontSize: 14, fontWeight: '700', color: TEXT_PRIMARY, lineHeight: 20 },
    itemMeta: { fontSize: 12, color: TEXT_SECONDARY, marginTop: 4, lineHeight: 18 },
    itemNoteBox: { flexDirection: 'row', alignItems: 'flex-start', marginTop: 6, backgroundColor: '#F8FAFC', padding: 8, borderRadius: 8, borderWidth: 1, borderColor: '#F1F5F9' },
    itemNote: { fontSize: 11, color: TEXT_SECONDARY, fontStyle: 'italic', flex: 1, lineHeight: 16 },
    
    priceContainer: { alignItems: 'flex-end', justifyContent: 'flex-start', minWidth: 90 },
    discountWrap: { alignItems: 'flex-end' },
    originalPriceStrike: { fontSize: 11, color: TEXT_TERTIARY, textDecorationLine: 'line-through', textDecorationStyle: 'solid', marginBottom: 3, fontWeight: '500' },
    finalDiscountPrice: { fontSize: 14, fontWeight: '800', color: PRIMARY_COLOR },
    itemPrice: { fontSize: 14, fontWeight: '800', color: TEXT_PRIMARY },
    
    emptyText: { color: TEXT_TERTIARY, fontSize: 13, fontStyle: 'italic', textAlign: 'center', marginVertical: 16 },
    dashedLine: { height: 1, borderWidth: 1, borderColor: '#F1F5F9', borderStyle: 'dashed', borderRadius: 1 },

    promoTagPill: { backgroundColor: PRIMARY_LIGHT, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: PRIMARY_BORDER, marginTop: 6, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start' },
    promoTagText: { fontSize: 10, fontWeight: '700', color: PRIMARY_COLOR },

    
    // === SUMMARY ===
    summaryDivider: { height: 1, backgroundColor: '#F1F5F9', marginVertical: 20 },
    summaryContainer: { gap: 12 },
    feeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    feeLabel: { fontSize: 13, color: TEXT_SECONDARY, fontWeight: '500' },
    feeValue: { fontSize: 13, fontWeight: '700', color: TEXT_PRIMARY },
    grandTotalBox: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, paddingTop: 16, paddingBottom: 4, paddingHorizontal: 16, borderRadius: 14, backgroundColor: PRIMARY_LIGHT, borderWidth: 1, borderColor: PRIMARY_BORDER },
    grandTotalLabel: { fontSize: 14, fontWeight: '800', color: TEXT_PRIMARY },
    grandTotalSub: { fontSize: 10, fontWeight: '500', color: TEXT_TERTIARY, marginTop: 2, marginBottom: 8 },
    grandTotalValue: { fontSize: 22, fontWeight: '900', color: PRIMARY_COLOR, letterSpacing: -0.5 },
    
    // === STICKY FOOTER ===
    stickyFooter: { backgroundColor: CARD_BG, borderTopWidth: 1, borderTopColor: BORDER_COLOR, paddingHorizontal: 20, paddingTop: 16, shadowColor: '#000', shadowOffset: { width: 0, height: -4 }, shadowOpacity: 0.03, shadowRadius: 8, elevation: 8 },
    actionContainer: { width: '100%' },
    actionRow: { flexDirection: 'row', gap: 12 },

    
    // === ACTION MODAL OVERLAY ===
    overlayBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(15, 23, 42, 0.6)', justifyContent: 'center', alignItems: 'center', padding: 20, zIndex: 999 },
    actionModalCard: { backgroundColor: WHITE, width: '100%', maxWidth: 480, borderRadius: 28, padding: 28, shadowColor: '#000', shadowOffset: { width: 0, height: 16 }, shadowOpacity: 0.12, shadowRadius: 32, elevation: 24 },
    modalHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, paddingBottom: 16, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
    modalIconCircle: { width: 40, height: 40, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
    closeModalBtn: { width: 32, height: 32, borderRadius: 10, backgroundColor: SURFACE_COLOR, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: BORDER_COLOR },
    
    warningBox: { flexDirection: 'row', backgroundColor: DANGER_BG, padding: 14, borderRadius: 14, marginBottom: 20, alignItems: 'center', borderWidth: 1, borderColor: DANGER_BORDER },
    warningText: { fontSize: 12, color: '#991B1B', marginLeft: 10, flex: 1, lineHeight: 18, fontWeight: '500' },
    inputLabel: { fontSize: 13, fontWeight: '700', color: TEXT_PRIMARY, marginBottom: 10 },
    
    formTitle: { fontSize: 16, fontWeight: '800', color: TEXT_PRIMARY },
    formModalSub: { fontSize: 11, fontWeight: '500', color: TEXT_TERTIARY, marginTop: 2 },
    formTitleDanger: { fontSize: 18, fontWeight: '900', color: DANGER_COLOR },
    formSubtitle: { fontSize: 13, color: TEXT_SECONDARY, marginBottom: 20, lineHeight: 20 },
    inputArea: { backgroundColor: SURFACE_COLOR, borderWidth: 1.5, borderColor: BORDER_COLOR, borderRadius: 16, padding: 16, fontSize: 14, color: TEXT_PRIMARY, minHeight: 100, textAlignVertical: 'top', marginBottom: 24 },

    
    // === SPLIT BILL ===
    splitItemRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: SURFACE_COLOR, padding: 14, borderRadius: 14, marginBottom: 10, borderWidth: 1, borderColor: BORDER_COLOR },
    splitControlBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: WHITE, borderRadius: 12, borderWidth: 1, borderColor: BORDER_COLOR, padding: 4 },
    splitCtrlBtn: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    splitQtyText: { fontSize: 16, fontWeight: '900', color: TEXT_PRIMARY, minWidth: 32, textAlign: 'center', marginHorizontal: 6 },
    
    // === PAYMENT SEGMENTED ===
    segmentedContainer: { flexDirection: 'row', backgroundColor: SURFACE_COLOR, borderRadius: 14, padding: 5, marginBottom: 20, borderWidth: 1, borderColor: BORDER_COLOR },
    segmentBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 14, borderRadius: 12 },
    segmentBtnActive: { backgroundColor: PRIMARY_COLOR, shadowColor: PRIMARY_COLOR, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.25, shadowRadius: 10, elevation: 4 },
    segmentText: { fontSize: 13, fontWeight: '700', color: TEXT_SECONDARY },
    segmentTextActive: { color: '#FFFFFF' },

    // === PAYMENT BREAKDOWN ===
    paymentBreakdownBox: { backgroundColor: SURFACE_COLOR, borderRadius: 14, padding: 18, marginBottom: 24, borderWidth: 1, borderColor: BORDER_COLOR },
    paymentBreakdownRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10 },
    paymentBreakdownLabel: { fontSize: 12, color: TEXT_SECONDARY, fontWeight: '500' },
    paymentBreakdownValue: { fontSize: 12, color: TEXT_PRIMARY, fontWeight: '700' },
    paymentBreakdownDivider: { height: 1, backgroundColor: BORDER_COLOR, marginVertical: 10 },
    paymentBreakdownTotalLabel: { fontSize: 14, color: TEXT_PRIMARY, fontWeight: '800' },
    paymentBreakdownTotalValue: { fontSize: 16, color: PRIMARY_COLOR, fontWeight: '900' },


    // === BUTTONS ===
    btn: { paddingVertical: 16, borderRadius: 14, flexDirection: 'row', justifyContent: 'center', alignItems: 'center' },
    btnPrimary: { backgroundColor: PRIMARY_COLOR, shadowColor: PRIMARY_COLOR, shadowOffset: {width: 0, height: 6}, shadowOpacity: 0.25, shadowRadius: 12, elevation: 4 },
    btnSuccess: { backgroundColor: SUCCESS_COLOR, shadowColor: SUCCESS_COLOR, shadowOffset: {width: 0, height: 4}, shadowOpacity: 0.2, shadowRadius: 8, elevation: 3 },
    btnDanger: { backgroundColor: DANGER_COLOR, shadowColor: DANGER_COLOR, shadowOffset: {width: 0, height: 4}, shadowOpacity: 0.2, shadowRadius: 8, elevation: 3 },
    btnOutlineDanger: { backgroundColor: WHITE, borderWidth: 1.5, borderColor: DANGER_BORDER },
    btnOutlineBlue: { backgroundColor: PRIMARY_LIGHT, borderWidth: 1.5, borderColor: PRIMARY_BORDER },
    btnLight: { backgroundColor: SURFACE_COLOR, borderWidth: 1.5, borderColor: BORDER_COLOR, flex: 1 },
    btnTextLight: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
    btnTextDark: { color: TEXT_SECONDARY, fontSize: 14, fontWeight: '700' },
    btnTextDanger: { color: DANGER_COLOR, fontSize: 14, fontWeight: '700' },


    // === QRIS SECTION ===
    qrisContentLayout: { width: '100%', backgroundColor: CARD_BG, borderRadius: 24, overflow: 'hidden', borderWidth: 1, borderColor: BORDER_COLOR },
    qrisContentTablet: { flexDirection: 'row', alignItems: 'stretch', padding: 36 },
    qrisTabletLeft: { flex: 1, paddingRight: 36, justifyContent: 'center' },
    qrisTabletRight: { flex: 1, alignItems: 'center', justifyContent: 'center', borderLeftWidth: 1, borderLeftColor: BORDER_COLOR, paddingLeft: 36 },
    qrisContentMobile: { flexDirection: 'column', padding: 24 },
    qrisMobileTop: { width: '100%', alignItems: 'center' },
    qrisMobileMiddle: { width: '100%', alignItems: 'center' },
    
    qrisHeaderPro: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', marginBottom: 24 },
    qrisHeaderLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    qrisIconBox: { width: 48, height: 48, borderRadius: 14, backgroundColor: PRIMARY_LIGHT, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: PRIMARY_BORDER },
    qrisTitlePro: { fontSize: 18, fontWeight: '800', color: TEXT_PRIMARY },
    qrisSubtitlePro: { fontSize: 12, color: TEXT_SECONDARY, marginTop: 3, fontWeight: '500' },
    
    qrisTotalBoxPro: { width: '100%', backgroundColor: SURFACE_COLOR, paddingVertical: 20, paddingHorizontal: 24, borderRadius: 16, alignItems: 'center', marginBottom: 24, borderWidth: 1, borderColor: BORDER_COLOR },
    qrisTotalLabelPro: { fontSize: 11, fontWeight: '700', color: TEXT_TERTIARY, textTransform: 'uppercase', letterSpacing: 1.2, marginBottom: 6 },
    qrisTotalValuePro: { fontSize: 28, fontWeight: '900', color: PRIMARY_COLOR, letterSpacing: -0.5 },
    qrisInvoiceSubPro: { fontSize: 11, color: TEXT_TERTIARY, marginTop: 6, fontWeight: '600' },
    
    qrContainerPro: { aspectRatio: 1, padding: 16, backgroundColor: WHITE, borderRadius: 24, borderWidth: 1.5, borderColor: BORDER_COLOR, shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.06, shadowRadius: 24, elevation: 6 },
    qrWebViewWrapperPro: { flex: 1, borderRadius: 12, overflow: 'hidden' },
    qrWebView: { flex: 1, backgroundColor: 'transparent' },
    qrErrorBox: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: SURFACE_COLOR, borderRadius: 12 },
    qrErrorText: { fontSize: 14, fontWeight: '800', color: TEXT_PRIMARY, marginTop: 12 },
    qrErrorSub: { fontSize: 12, color: TEXT_SECONDARY, marginTop: 4, textAlign: 'center', paddingHorizontal: 12 },


    // === QRIS FOOTER ===
    qrisFooterPro: { gap: 14, width: '100%', marginTop: 24 },
    timerRowPro: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
    timerIconCircle: { width: 28, height: 28, borderRadius: 14, backgroundColor: PRIMARY_LIGHT, justifyContent: 'center', alignItems: 'center' },
    timerTextPro: { fontSize: 14, fontWeight: '600', color: TEXT_SECONDARY },
    timerValueHighlight: { fontWeight: '900', color: PRIMARY_COLOR, fontSize: 15 },
    statusPillPro: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: 14, paddingHorizontal: 20, backgroundColor: PRIMARY_LIGHT, borderRadius: 100, borderWidth: 1, borderColor: PRIMARY_BORDER },
    statusTextPro: { fontSize: 13, fontWeight: '700', color: PRIMARY_COLOR },
    
    btnChangeMethodPro: { marginTop: 4, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: SURFACE_COLOR, paddingVertical: 14, borderRadius: 14, borderWidth: 1.5, borderColor: BORDER_COLOR },
    btnChangeMethodTextPro: { fontSize: 13, fontWeight: '700', color: TEXT_SECONDARY },
});
